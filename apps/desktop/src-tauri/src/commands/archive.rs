// SPDX-License-Identifier: GPL-3.0-or-later
//! The archive viewer's commands: list a zip / tar / tar.gz / gz file, read one of its entries
//! and extract entries into a folder on the same file system, on this device or on a host.
//!
//! Local archives are read in place. Archives on hosts are copied to a private temporary file
//! first (zip needs random access; up to [`MAX_REMOTE_BYTES`]) and the copy is kept while the
//! file is unchanged, so opening entries one after another does not download it again. The
//! formats themselves and the safety rules (zip-slip, links, caps) live in `archive_read.rs`.

use crate::commands::archive_read::{
    self as ar, FileMeta, Kind, Outcome, Selection, SkipReason, read_error,
};
use crate::commands::containers::container_key;
use crate::commands::files::{FilesState, FsSource, map_fs};
use crate::error::{CmdError, CmdResult, ErrorCode};
use base64::Engine as _;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sftp_engine::{EntryKind, FileSystem, FsError, FsKind, WriteMode, text};
use specta::Type;
use std::collections::{HashSet, VecDeque};
use std::io::Read;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::runtime::Handle;

/// Largest archive on a host that is copied for viewing.
const MAX_REMOTE_BYTES: u64 = 1 << 30;
/// Host archives kept as local copies at once.
const MAX_COPIES: usize = 2;
/// Default and largest number of bytes [`archive_read_entry`] returns.
const DEFAULT_ENTRY_BYTES: u64 = 16 << 20;
const MAX_ENTRY_BYTES: u64 = 64 << 20;
/// How often extraction reports progress.
const PROGRESS_EVERY: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ArchiveEntryKind {
    File,
    Dir,
    Symlink,
    Other,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    /// `/`-separated path inside the archive (no `./`, no trailing `/`).
    pub path: String,
    pub size: f64,
    pub compressed_size: Option<f64>,
    /// Milliseconds since the epoch (see [`ArchiveListing::local_times`]).
    pub mtime: Option<f64>,
    pub kind: ArchiveEntryKind,
    pub encrypted: bool,
    /// Target of a link (tar).
    pub link_target: Option<String>,
    /// The name would land outside a destination folder (`..`, absolute): never extracted.
    pub unsafe_path: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListing {
    /// `zip`, `tar`, `tar.gz` or `gz`.
    pub format: String,
    pub entries: Vec<ArchiveEntry>,
    /// Not every entry is listed (more than 100 000, or the archive is damaged: `warning`).
    pub truncated: bool,
    /// `mtime`s are wall-clock times (zip) written as if they were UTC.
    pub local_times: bool,
    pub warning: Option<String>,
    /// Size of the archive file.
    pub archive_size: f64,
}

/// One entry's content, like [`crate::commands::editor::TextFile`].
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntryContent {
    pub entry: String,
    pub size: f64,
    /// The text, when it decodes as text (and `raw` was not asked for).
    pub text: Option<String>,
    pub encoding: String,
    /// The bytes, base64-encoded: for binary entries and with `raw`.
    pub data: Option<String>,
    pub binary: bool,
    pub too_large: bool,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExtractRequest {
    pub source: FsSource,
    /// The archive.
    pub path: String,
    /// Entries to extract (a folder takes everything below it); `None`: all of them.
    pub entries: Option<Vec<String>>,
    /// Folder to extract into, on the archive's file system (created if missing).
    pub dest_dir: String,
    /// Replace files that exist (asked first); otherwise they are kept and reported.
    pub overwrite: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ArchiveSkipReason {
    /// The name would land outside the destination (`..`, absolute path, drive letter).
    UnsafePath,
    /// Symbolic and hard links are never created.
    Link,
    /// Devices, FIFOs.
    Special,
    Encrypted,
    /// A compression method that is not supported.
    Unsupported,
    /// A folder where a file goes, or a symbolic link at the destination.
    Blocked,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSkipped {
    pub path: String,
    pub reason: ArchiveSkipReason,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExtractReport {
    pub files: u32,
    pub dirs: u32,
    pub bytes: f64,
    /// Files that already exist and were kept (`overwrite` off).
    pub existing: Vec<String>,
    pub skipped: Vec<ArchiveSkipped>,
    pub skipped_total: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveProgress {
    pub files: u32,
    pub bytes: f64,
}

/// A host archive copied to a temporary file.
struct Copy {
    key: String,
    size: u64,
    modified: Option<SystemTime>,
    file: Arc<tempfile::NamedTempFile>,
}

/// Local copies of archives on hosts.
#[derive(Default)]
pub struct ArchiveState {
    copies: Mutex<VecDeque<Copy>>,
    /// One download at a time (two views of the same archive share it).
    downloading: tokio::sync::Mutex<()>,
}

impl ArchiveState {
    /// Deletes the copies (on vault lock).
    pub fn reset(&self) {
        self.copies.lock().clear();
    }

    fn cached(
        &self,
        key: &str,
        size: u64,
        modified: Option<SystemTime>,
    ) -> Option<Arc<tempfile::NamedTempFile>> {
        let mut copies = self.copies.lock();
        let i = copies.iter().position(|c| c.key == key)?;
        if copies[i].size == size && copies[i].modified == modified {
            return Some(copies[i].file.clone());
        }
        copies.remove(i);
        None
    }

    /// A local copy of `path` on `fs` (a host), downloaded unless an unchanged one is kept.
    async fn copy_of(
        &self,
        fs: &dyn FileSystem,
        key: String,
        path: &str,
    ) -> CmdResult<Arc<tempfile::NamedTempFile>> {
        let _one = self.downloading.lock().await;
        let meta = fs.stat(path).await.map_err(map_fs)?;
        if meta.kind != EntryKind::File {
            return Err(CmdError::invalid(format!("{path} is not a file")));
        }
        if let Some(f) = self.cached(&key, meta.size, meta.modified) {
            return Ok(f);
        }
        if meta.size > MAX_REMOTE_BYTES {
            return Err(CmdError::new(
                ErrorCode::Unsupported,
                format!(
                    "Archives on hosts can be opened up to {} GiB; download this one first.",
                    MAX_REMOTE_BYTES >> 30
                ),
            ));
        }
        let tmp = tempfile::Builder::new()
            .prefix("termwire-archive-")
            .tempfile()
            .map_err(|e| CmdError::internal(format!("no temporary file: {e}")))?;
        let file = tmp
            .as_file()
            .try_clone()
            .map_err(|e| CmdError::internal(e.to_string()))?;
        let mut out = tokio::fs::File::from_std(file);
        let mut r = fs.open_read(path, 0).await.map_err(map_fs)?;
        // The file may have grown since `stat`.
        let n = tokio::io::copy(&mut (&mut r).take(MAX_REMOTE_BYTES + 1), &mut out)
            .await
            .map_err(|e| io_error(&e, path))?;
        if n > MAX_REMOTE_BYTES {
            return Err(CmdError::invalid(format!("{path} grew while it was read")));
        }
        out.flush()
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?;
        let tmp = Arc::new(tmp);
        let mut copies = self.copies.lock();
        copies.push_back(Copy {
            key,
            size: meta.size,
            modified: meta.modified,
            file: tmp.clone(),
        });
        while copies.len() > MAX_COPIES {
            copies.pop_front();
        }
        Ok(tmp)
    }
}

/// A local I/O error as a command error (with the matching code).
fn io_error(e: &std::io::Error, path: &str) -> CmdError {
    map_fs(match e.kind() {
        std::io::ErrorKind::NotFound => FsError::NotFound(path.to_owned()),
        std::io::ErrorKind::PermissionDenied => FsError::PermissionDenied(path.to_owned()),
        _ => FsError::Io(format!("{path}: {e}")),
    })
}

fn source_key(source: &FsSource, path: &str) -> String {
    match source {
        FsSource::Local => format!("local\n{path}"),
        FsSource::Remote { host_id } => format!("host:{host_id}\n{path}"),
        FsSource::Session { session_id } => format!("session:{session_id}\n{path}"),
        FsSource::Container { place, container } => {
            format!("container:{}\n{path}", container_key(place, container))
        }
    }
}

/// The archive's file system and a readable handle on the archive (or its local copy).
async fn open(
    app: &AppHandle,
    files: &FilesState,
    archives: &ArchiveState,
    source: &FsSource,
    path: &str,
) -> CmdResult<(Arc<dyn FileSystem>, std::fs::File)> {
    let fs = files.fs(app, source).await?;
    let file = match fs.kind() {
        FsKind::Local => {
            let p = path.to_owned();
            blocking(move || {
                let f = std::fs::File::open(&p).map_err(|e| io_error(&e, &p))?;
                let meta = f.metadata().map_err(|e| io_error(&e, &p))?;
                if !meta.is_file() {
                    return Err(CmdError::invalid(format!("{p} is not a file")));
                }
                Ok(f)
            })
            .await?
        }
        FsKind::Remote => {
            let copy = archives
                .copy_of(&*fs, source_key(source, path), path)
                .await?;
            copy.reopen()
                .map_err(|e| CmdError::internal(format!("the local copy is gone: {e}")))?
        }
    };
    Ok((fs, file))
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
}

fn count(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn entry_of(i: ar::Item) -> ArchiveEntry {
    ArchiveEntry {
        path: i.path,
        size: i.size as f64,
        compressed_size: i.compressed_size.map(|s| s as f64),
        mtime: i.mtime.map(|t| t as f64 * 1000.0),
        kind: match i.kind {
            Kind::File => ArchiveEntryKind::File,
            Kind::Dir => ArchiveEntryKind::Dir,
            Kind::Symlink => ArchiveEntryKind::Symlink,
            Kind::Other => ArchiveEntryKind::Other,
        },
        encrypted: i.encrypted,
        link_target: i.link,
        unsafe_path: i.unsafe_path,
    }
}

/// Lists the entries of archive `path` (zip and zip-based formats, tar, tar.gz, gz).
#[tauri::command]
#[specta::specta]
pub async fn archive_list(
    app: AppHandle,
    files: State<'_, FilesState>,
    archives: State<'_, ArchiveState>,
    source: FsSource,
    path: String,
) -> CmdResult<ArchiveListing> {
    let (_, file) = open(&app, &files, &archives, &source, &path).await?;
    blocking(move || {
        let size = file.metadata().map_or(0, |m| m.len());
        let l = ar::list(std::io::BufReader::new(file), &path)?;
        Ok(ArchiveListing {
            format: l.format.id().to_owned(),
            entries: l.items.into_iter().map(entry_of).collect(),
            truncated: l.truncated,
            local_times: l.local_times,
            warning: l.warning,
            archive_size: size as f64,
        })
    })
    .await
}

/// Reads file `entry` of archive `path`: text with its encoding, or base64 bytes for binary
/// entries (always with `raw`). Entries larger than `max_bytes` (default 16 MiB, at most
/// 64 MiB) come back `too_large` and empty.
#[tauri::command]
#[specta::specta]
#[allow(
    clippy::too_many_arguments,
    reason = "the command's arguments, plus its state"
)]
pub async fn archive_read_entry(
    app: AppHandle,
    files: State<'_, FilesState>,
    archives: State<'_, ArchiveState>,
    source: FsSource,
    path: String,
    entry: String,
    max_bytes: Option<f64>,
    raw: bool,
) -> CmdResult<ArchiveEntryContent> {
    let max = max_bytes.map_or(DEFAULT_ENTRY_BYTES, |m| {
        (m.max(0.0) as u64).min(MAX_ENTRY_BYTES)
    });
    let (_, file) = open(&app, &files, &archives, &source, &path).await?;
    blocking(move || {
        let read = ar::read_entry(std::io::BufReader::new(file), &path, &entry, max)?;
        let mut out = ArchiveEntryContent {
            entry,
            size: read.size as f64,
            text: None,
            encoding: text::TextEncoding::Utf8.id().to_owned(),
            data: None,
            binary: false,
            too_large: read.too_large,
        };
        if read.too_large {
            return Ok(out);
        }
        let decoded = if raw { None } else { text::decode(&read.bytes) };
        if let Some((t, enc)) = decoded {
            out.text = Some(t);
            enc.id().clone_into(&mut out.encoding);
        } else {
            out.binary = !raw;
            out.data = Some(base64::engine::general_purpose::STANDARD.encode(&read.bytes));
        }
        Ok(out)
    })
    .await
}

/// Extracts entries of an archive into a folder on the same file system. Names that would
/// land outside the folder, links and special files are skipped and reported; existing files
/// are kept (and listed) unless `overwrite` is set. Progress goes to `progress`.
#[tauri::command]
#[specta::specta]
pub async fn archive_extract(
    app: AppHandle,
    files: State<'_, FilesState>,
    archives: State<'_, ArchiveState>,
    request: ArchiveExtractRequest,
    progress: Channel<ArchiveProgress>,
) -> CmdResult<ArchiveExtractReport> {
    let ArchiveExtractRequest {
        source,
        path,
        entries,
        dest_dir,
        overwrite,
    } = request;
    if dest_dir.trim().is_empty() {
        return Err(CmdError::invalid("no destination folder"));
    }
    let (fs, file) = open(&app, &files, &archives, &source, &path).await?;
    // The destination: an existing folder (links to one are fine: the user chose it), or a
    // new one.
    match fs.stat(&dest_dir).await {
        Ok(e) if e.kind == EntryKind::Dir => {}
        Ok(_) => return Err(CmdError::invalid(format!("{dest_dir} is not a folder"))),
        Err(FsError::NotFound(_)) => fs.create_dir_all(&dest_dir).await.map_err(map_fs)?,
        Err(e) => return Err(map_fs(e)),
    }
    let selection = entries.map_or(Selection::All, Selection::Paths);
    let handle = Handle::current();
    let report = blocking(move || {
        let mut sink = FsSink::new(handle, fs, dest_dir);
        let mut last = Instant::now();
        let mut tick = |r: &ar::Report| {
            if last.elapsed() >= PROGRESS_EVERY {
                last = Instant::now();
                let _ = progress.send(ArchiveProgress {
                    files: count(r.files),
                    bytes: r.bytes as f64,
                });
            }
        };
        ar::extract(
            std::io::BufReader::new(file),
            &path,
            &selection,
            overwrite,
            &mut sink,
            &mut tick,
        )
    })
    .await?;
    Ok(ArchiveExtractReport {
        files: count(report.files),
        dirs: count(report.dirs),
        bytes: report.bytes as f64,
        existing: report.existing,
        skipped: report
            .skipped
            .into_iter()
            .map(|(path, why)| ArchiveSkipped {
                path,
                reason: match why {
                    SkipReason::UnsafePath => ArchiveSkipReason::UnsafePath,
                    SkipReason::Link => ArchiveSkipReason::Link,
                    SkipReason::Special => ArchiveSkipReason::Special,
                    SkipReason::Encrypted => ArchiveSkipReason::Encrypted,
                    SkipReason::Unsupported => ArchiveSkipReason::Unsupported,
                    SkipReason::Blocked => ArchiveSkipReason::Blocked,
                },
            })
            .collect(),
        skipped_total: count(report.skipped_total),
    })
}

/// Writes extracted entries to a folder of a [`FileSystem`] (local or SFTP), from a blocking
/// thread. Never follows a symbolic link at the destination: folders on the way are checked
/// with `lstat`, files are created with `O_EXCL` (an existing one is removed first only with
/// `overwrite`, and only if it is a regular file).
struct FsSink {
    rt: Handle,
    fs: Arc<dyn FileSystem>,
    root: String,
    /// Folders checked or created so far.
    dirs: HashSet<String>,
    /// Files written by this extraction (a later entry of the same name replaces them).
    written: HashSet<String>,
}

impl FsSink {
    fn new(rt: Handle, fs: Arc<dyn FileSystem>, root: String) -> Self {
        Self {
            rt,
            fs,
            root,
            dirs: HashSet::new(),
            written: HashSet::new(),
        }
    }

    fn path_of(&self, parts: &[&str]) -> CmdResult<String> {
        let mut p = self.root.clone();
        for part in parts {
            p = self.fs.join(&p, part).map_err(map_fs)?;
        }
        Ok(p)
    }

    fn write_to(&self, path: &str, data: &mut dyn Read) -> CmdResult<u64> {
        let fs = &self.fs;
        let mut w = self
            .rt
            .block_on(fs.open_write(path, WriteMode::CreateNew))
            .map_err(map_fs)?;
        let mut buf = vec![0u8; 64 * 1024];
        let mut n = 0u64;
        let result = loop {
            let k = match data.read(&mut buf) {
                Ok(0) => break Ok(()),
                Ok(k) => k,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => break Err(read_error(&e)),
            };
            if let Err(e) = self.rt.block_on(w.write_all(&buf[..k])) {
                break Err(io_error(&e, path));
            }
            n += k as u64;
        };
        let result = result.and_then(|()| {
            self.rt
                .block_on(w.shutdown())
                .map_err(|e| io_error(&e, path))
        });
        if let Err(e) = result {
            drop(w);
            let _ = self.rt.block_on(fs.remove_file(path));
            return Err(e);
        }
        Ok(n)
    }
}

impl ar::Sink for FsSink {
    fn windows(&self) -> bool {
        self.fs.kind() == FsKind::Local && cfg!(windows)
    }

    fn dir(&mut self, parts: &[&str]) -> CmdResult<Outcome> {
        let mut p = self.root.clone();
        for part in parts {
            p = self.fs.join(&p, part).map_err(map_fs)?;
            if self.dirs.contains(&p) {
                continue;
            }
            match self.rt.block_on(self.fs.lstat(&p)) {
                Ok(e) if e.kind == EntryKind::Dir => {}
                Ok(e) if e.kind == EntryKind::Symlink => {
                    return Ok(Outcome::Blocked(format!("{p} is a symbolic link")));
                }
                Ok(_) => return Ok(Outcome::Blocked(format!("{p} is a file"))),
                Err(FsError::NotFound(_)) => {
                    self.rt.block_on(self.fs.mkdir(&p)).map_err(map_fs)?;
                }
                Err(e) => return Err(map_fs(e)),
            }
            self.dirs.insert(p.clone());
        }
        Ok(Outcome::Done(0))
    }

    fn file(
        &mut self,
        parts: &[&str],
        overwrite: bool,
        meta: FileMeta,
        data: &mut dyn Read,
    ) -> CmdResult<Outcome> {
        let path = self.path_of(parts)?;
        match self.rt.block_on(self.fs.lstat(&path)) {
            Ok(e) if e.kind == EntryKind::File => {
                if !overwrite && !self.written.contains(&path) {
                    return Ok(Outcome::Exists);
                }
                self.rt
                    .block_on(self.fs.remove_file(&path))
                    .map_err(map_fs)?;
            }
            Ok(e) if e.kind == EntryKind::Symlink => {
                return Ok(Outcome::Blocked(format!("{path} is a symbolic link")));
            }
            Ok(_) => return Ok(Outcome::Blocked(format!("{path} is in the way"))),
            Err(FsError::NotFound(_)) => {}
            Err(e) => return Err(map_fs(e)),
        }
        let n = self.write_to(&path, data)?;
        self.written.insert(path.clone());
        // Executable files stay executable (without set-id bits or write access for others).
        if let Some(mode) = meta.mode
            && mode & 0o111 != 0
        {
            let _ = self.rt.block_on(self.fs.chmod(&path, 0o755));
        }
        if let Some(t) = meta.mtime.and_then(|s| u64::try_from(s).ok()) {
            let _ = self.rt.block_on(self.fs.set_times(
                &path,
                UNIX_EPOCH + Duration::from_secs(t),
                None,
            ));
        }
        Ok(Outcome::Done(n))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap()
    }

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in files {
            w.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    fn extract_to(
        rt: &tokio::runtime::Runtime,
        dest: &std::path::Path,
        z: Vec<u8>,
        overwrite: bool,
    ) -> CmdResult<ar::Report> {
        let mut sink = FsSink::new(
            rt.handle().clone(),
            Arc::new(sftp_engine::Local),
            dest.to_string_lossy().into_owned(),
        );
        ar::extract(
            Cursor::new(z),
            "x.zip",
            &Selection::All,
            overwrite,
            &mut sink,
            &mut |_| {},
        )
    }

    #[test]
    fn writes_files_and_never_leaves_the_destination() {
        let rt = runtime();
        let root = tempfile::tempdir().unwrap();
        let dest = root.path().join("out");
        std::fs::create_dir(&dest).unwrap();
        let z = zip_of(&[
            ("a/b.txt", b"hello"),
            ("../escape.txt", b"x"),
            ("a/../../escape2.txt", b"x"),
        ]);
        let r = extract_to(&rt, &dest, z, false).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(r.skipped_total, 2);
        assert_eq!(std::fs::read(dest.join("a/b.txt")).unwrap(), b"hello");
        assert!(!root.path().join("escape.txt").exists());
        assert!(!root.path().join("escape2.txt").exists());
    }

    #[test]
    fn keeps_existing_files_unless_told_to_overwrite() {
        let rt = runtime();
        let dest = tempfile::tempdir().unwrap();
        std::fs::write(dest.path().join("f.txt"), b"mine").unwrap();
        let z = zip_of(&[("f.txt", b"theirs")]);
        let r = extract_to(&rt, dest.path(), z.clone(), false).unwrap();
        assert_eq!(r.existing, ["f.txt"]);
        assert_eq!(std::fs::read(dest.path().join("f.txt")).unwrap(), b"mine");
        let r = extract_to(&rt, dest.path(), z, true).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(std::fs::read(dest.path().join("f.txt")).unwrap(), b"theirs");
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_through_a_symlink_at_the_destination() {
        let rt = runtime();
        let root = tempfile::tempdir().unwrap();
        let dest = root.path().join("out");
        let outside = root.path().join("outside");
        std::fs::create_dir(&dest).unwrap();
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, dest.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.join("t.txt"), dest.join("t.txt")).unwrap();
        let z = zip_of(&[("link/x.txt", b"x"), ("t.txt", b"x")]);
        let r = extract_to(&rt, &dest, z, true).unwrap();
        assert_eq!(r.files, 0);
        assert_eq!(r.skipped_total, 2);
        assert!(!outside.join("x.txt").exists());
        assert!(!outside.join("t.txt").exists());
    }

    #[test]
    fn removes_the_partial_file_when_a_cap_is_hit() {
        let rt = runtime();
        let dest = tempfile::tempdir().unwrap();
        let mut sink = FsSink::new(
            rt.handle().clone(),
            Arc::new(sftp_engine::Local),
            dest.path().to_string_lossy().into_owned(),
        );
        struct Failing(u32);
        impl Read for Failing {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                self.0 += 1;
                if self.0 > 3 {
                    return Err(std::io::Error::other(ar::LimitExceeded("too big".into())));
                }
                buf[0] = b'x';
                Ok(1)
            }
        }
        let err = ar::Sink::file(
            &mut sink,
            &["big.bin"],
            false,
            FileMeta::default(),
            &mut Failing(0),
        )
        .unwrap_err();
        assert_eq!(err.message, "too big");
        assert!(!dest.path().join("big.bin").exists());
    }
}
