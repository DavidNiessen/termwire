// SPDX-License-Identifier: GPL-3.0-or-later
//! File manager commands for the dual-pane SFTP view (local and remote file systems), the
//! transfer queue and edit-and-upload sessions.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::net::ConnectionPool;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sftp_engine::{
    ConflictPolicy, EditSession, Entry, EntryKind, FileSystem, Local, MoveConflict, Remote,
    TransferEvent, TransferOptions, TransferQueue, TransferRequest, move_into,
};
use specta::Type;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

pub const EDIT_EVENT: &str = "sftp://edited";
/// The transfer queue changed (a transfer was queued, changed state or was cleared), whoever
/// started it: every window reads the queue again. Mere progress is not told.
pub const TRANSFERS_EVENT: &str = "sftp://transfers";

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FsSource {
    Local,
    #[serde(rename_all = "camelCase")]
    Remote {
        host_id: String,
    },
    /// The SFTP channel on a terminal session's own connection (no second login).
    #[serde(rename_all = "camelCase")]
    Session {
        session_id: String,
    },
    /// A Docker or Podman container or a Kubernetes pod (its files read through `sh` in it).
    Container {
        place: crate::commands::containers::ContainerPlace,
        container: container_engine::ContainerRef,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FileKind {
    File,
    Dir,
    Symlink,
    Other,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: FileKind,
    pub size: Option<f64>,
    pub modified: Option<f64>,
    pub permissions: String,
    pub mode: u32,
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FsListing {
    pub path: String,
    pub entries: Vec<FileEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TransferState {
    Queued,
    Running,
    Paused,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: String,
    pub name: String,
    /// What is copied (file or directory), on [`Transfer::from_place`].
    pub source_path: String,
    /// Where it goes, on [`Transfer::to_place`] (the requested path: keeping both copies of a
    /// conflicting file may give the copy another name).
    pub destination_path: String,
    /// Where the source is (see [`place_key`]): `local`, `host:<id>`, `session:<id>` or
    /// `container:<key>`; empty until the transfer is registered.
    pub from_place: String,
    /// Where the destination is, as [`Transfer::from_place`].
    pub to_place: String,
    pub state: TransferState,
    pub done: f64,
    pub total: f64,
    pub rate: f64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditedFile {
    pub edit_id: String,
    pub name: String,
}

/// Where a transfer's source and destination are (see [`place_key`]).
type Endpoints = (String, String);

/// An SFTP session and the pooled connection it was opened on.
type CachedRemote = (ssh_engine::Connection, Arc<dyn FileSystem>);

/// File-system handles, transfer queue and edit sessions.
pub struct FilesState {
    /// SFTP sessions by host id, with the pooled connection each was opened on.
    remotes: Mutex<HashMap<String, CachedRemote>>,
    queue: TransferQueue,
    transfers: Arc<Mutex<Vec<Transfer>>>,
    /// Source and destination host of each queued transfer (by id), set when it is queued.
    endpoints: Mutex<HashMap<String, Endpoints>>,
    edits: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<EditSession>>>>>,
    /// Tells the windows that the queue changed (see [`FilesState::new`]).
    changed: Arc<dyn Fn() + Send + Sync>,
}

impl FilesState {
    /// `changed` is told (outside any lock) whenever transfers are queued, change state or are
    /// cleared, not on mere progress: windows read the queue again then.
    pub fn new(changed: impl Fn() + Send + Sync + 'static) -> Self {
        let (queue, mut events) = TransferQueue::new(3, None);
        let transfers: Arc<Mutex<Vec<Transfer>>> = Arc::default();
        let changed: Arc<dyn Fn() + Send + Sync> = Arc::new(changed);
        let t = transfers.clone();
        let tell = changed.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(ev) = events.recv().await {
                let mut list = t.lock();
                let mut moved = apply_event(&mut list, ev);
                // A burst (a folder of files queued at once) is told once.
                while let Ok(ev) = events.try_recv() {
                    moved |= apply_event(&mut list, ev);
                }
                drop(list);
                if moved {
                    tell();
                }
            }
        });
        Self {
            remotes: Mutex::default(),
            queue,
            transfers,
            endpoints: Mutex::default(),
            edits: Arc::default(),
            changed,
        }
    }

    pub async fn fs(&self, app: &AppHandle, source: &FsSource) -> CmdResult<Arc<dyn FileSystem>> {
        match source {
            FsSource::Local => Ok(Arc::new(Local)),
            FsSource::Remote { host_id } => {
                // No lock is held while connecting: that can wait for the user.
                let pool = app.state::<ConnectionPool>();
                let conn = pool.get(app, host_id).await?;
                // The pool reconnects when the connection dropped: a session opened on an
                // earlier connection is dead and is replaced.
                if let Some((c, fs)) = self.remotes.lock().get(host_id)
                    && c.id() == conn.id()
                    && !c.is_closed()
                {
                    return Ok(fs.clone());
                }
                let sftp = conn.sftp().await.map_err(crate::net::map_ssh)?;
                // Listings go through their own channel, read with a size limit.
                let lister = conn.sftp_raw().await.map_err(crate::net::map_ssh)?;
                let fs: Arc<dyn FileSystem> = Arc::new(Remote::with_lister(sftp, lister));
                let mut remotes = self.remotes.lock();
                // Another caller may have opened one on this connection meanwhile: share it.
                if let Some((c, existing)) = remotes.get(host_id)
                    && c.id() == conn.id()
                {
                    return Ok(existing.clone());
                }
                remotes.insert(host_id.clone(), (conn, fs.clone()));
                Ok(fs)
            }
            FsSource::Session { session_id } => app
                .state::<crate::commands::complete::CompletionState>()
                .session_fs(session_id)
                .ok_or_else(|| {
                    CmdError::new(
                        ErrorCode::Unsupported,
                        "This session has no file channel (SFTP is only available over SSH).",
                    )
                }),
            FsSource::Container { place, container } => {
                let exec =
                    crate::commands::containers::container_exec(app, place, container).await?;
                Ok(Arc::new(container_engine::files::ExecFs::new(exec)))
            }
        }
    }

    /// The SFTP session already open for `host_id`, without connecting or waiting.
    pub fn cached(&self, host_id: &str) -> Option<Arc<dyn FileSystem>> {
        self.remotes
            .lock()
            .get(host_id)
            .filter(|(c, _)| !c.is_closed())
            .map(|(_, fs)| fs.clone())
    }

    /// Drops cached SFTP sessions and edit sessions (on vault lock).
    pub fn reset(&self) {
        self.remotes.lock().clear();
        self.edits.lock().clear();
    }
}

impl Default for FilesState {
    fn default() -> Self {
        Self::new(|| {})
    }
}

/// Applies a queue event to the list; `true` when a transfer was added or changed state (not
/// for progress).
fn apply_event(list: &mut Vec<Transfer>, ev: TransferEvent) -> bool {
    match ev {
        TransferEvent::Queued {
            id,
            source_path,
            destination_path,
        } => list.push(Transfer {
            id: id.to_string(),
            name: source_path
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or(&source_path)
                .to_owned(),
            source_path,
            destination_path,
            from_place: String::new(),
            to_place: String::new(),
            state: TransferState::Queued,
            done: 0.0,
            total: 0.0,
            rate: 0.0,
            error: None,
        }),
        TransferEvent::Started {
            id, bytes_total, ..
        } => {
            if let Some(x) = list.iter_mut().find(|x| x.id == id.to_string()) {
                x.state = TransferState::Running;
                x.total = bytes_total as f64;
            }
        }
        TransferEvent::Progress(p) => {
            if let Some(x) = list.iter_mut().find(|x| x.id == p.id.to_string()) {
                x.done = p.bytes_done as f64;
                x.total = p.bytes_total as f64;
                x.rate = p.bytes_per_second;
            }
            return false;
        }
        TransferEvent::Paused { id } => set(list, id, TransferState::Paused, None),
        TransferEvent::Resumed { id } => set(list, id, TransferState::Running, None),
        TransferEvent::Completed { id, bytes, .. } => {
            if let Some(x) = list.iter_mut().find(|x| x.id == id.to_string()) {
                x.state = TransferState::Done;
                x.done = bytes as f64;
                x.total = x.total.max(bytes as f64);
            }
        }
        TransferEvent::Failed { id, error } => set(list, id, TransferState::Failed, Some(error)),
        TransferEvent::Cancelled { id } => set(list, id, TransferState::Cancelled, None),
        TransferEvent::FileResumed { .. }
        | TransferEvent::FileCompleted { .. }
        | TransferEvent::FileSkipped { .. } => return false,
    }
    true
}

fn set(list: &mut [Transfer], id: u64, state: TransferState, error: Option<String>) {
    if let Some(x) = list.iter_mut().find(|x| x.id == id.to_string()) {
        x.state = state;
        x.error = error;
    }
}

/// A file-system error as a command error, with the matching code (`notFound`, `conflict`…).
pub(crate) fn map_fs(e: sftp_engine::FsError) -> CmdError {
    use sftp_engine::FsError as F;
    let code = match &e {
        F::NotFound(_) => ErrorCode::NotFound,
        F::AlreadyExists(_) | F::RemoteChanged(_) => ErrorCode::Conflict,
        F::PermissionDenied(_)
        | F::NotADirectory(_)
        | F::IsADirectory(_)
        | F::UnsafePath(_)
        | F::LimitExceeded(_) => ErrorCode::Invalid,
        F::Unsupported(_) => ErrorCode::Unsupported,
        F::Cancelled => ErrorCode::Cancelled,
        F::ConnectionLost(_) => ErrorCode::Network,
        _ => ErrorCode::Internal,
    };
    CmdError::new(code, e.to_string())
}

/// `rwxr-xr-x` style rendering of a Unix mode, prefixed with the file type.
pub fn mode_string(mode: u32, kind: FileKind) -> String {
    let t = match kind {
        FileKind::Dir => 'd',
        FileKind::Symlink => 'l',
        _ => '-',
    };
    let mut s = String::with_capacity(10);
    s.push(t);
    for shift in [6u32, 3, 0] {
        let bits = (mode >> shift) & 7;
        s.push(if bits & 4 != 0 { 'r' } else { '-' });
        s.push(if bits & 2 != 0 { 'w' } else { '-' });
        s.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    s
}

pub(crate) fn entry(e: Entry) -> FileEntry {
    let kind = match e.kind {
        EntryKind::File => FileKind::File,
        EntryKind::Dir => FileKind::Dir,
        EntryKind::Symlink => FileKind::Symlink,
        EntryKind::Other => FileKind::Other,
    };
    let mode = e.permissions.unwrap_or(0) & 0o7777;
    FileEntry {
        size: matches!(kind, FileKind::File).then_some(e.size as f64),
        modified: e
            .modified
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64),
        permissions: mode_string(mode, kind),
        mode,
        hidden: e.hidden,
        name: e.name,
        path: e.path,
        kind,
    }
}

/// Lists a directory (`None` = home directory).
#[tauri::command]
#[specta::specta]
pub async fn fs_list(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: Option<String>,
) -> CmdResult<FsListing> {
    let fs = files.fs(&app, &source).await?;
    let path = match path {
        Some(p) if !p.is_empty() => fs.canonicalize(&p).await.map_err(map_fs)?,
        _ => fs.home().await.map_err(map_fs)?,
    };
    let mut entries: Vec<FileEntry> = fs
        .list(&path)
        .await
        .map_err(map_fs)?
        .into_iter()
        .map(entry)
        .collect();
    entries.truncate(100_000);
    Ok(FsListing { path, entries })
}

/// Watches folders on this device for the UI: `owner` (a file tree of the window) wants `dirs`
/// watched, not their subfolders (none: nothing any more). Changes come as the
/// `fs://changed` event, with the paths of the folders as given here.
#[tauri::command]
#[specta::specta]
pub fn fs_watch(
    app: AppHandle,
    window: tauri::Window,
    watch: State<'_, crate::fs_watch::FsWatch>,
    owner: String,
    dirs: Vec<String>,
) {
    let owner = format!("ui:{}:{owner}", window.label());
    let dirs = dirs.into_iter().map(std::path::PathBuf::from).collect();
    watch.set(&app, &owner, dirs, None);
}

/// Stops the watching the window asked for before (it was loaded again).
#[tauri::command]
#[specta::specta]
pub fn fs_watch_reset(
    app: AppHandle,
    window: tauri::Window,
    watch: State<'_, crate::fs_watch::FsWatch>,
) {
    watch.forget(&app, &format!("ui:{}:", window.label()));
}

/// Creates a directory.
#[tauri::command]
#[specta::specta]
pub async fn fs_mkdir(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
) -> CmdResult<()> {
    files
        .fs(&app, &source)
        .await?
        .mkdir(&path)
        .await
        .map_err(map_fs)
}

/// Renames / moves an entry within one file system.
#[tauri::command]
#[specta::specta]
pub async fn fs_rename(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    from: String,
    to: String,
) -> CmdResult<()> {
    files
        .fs(&app, &source)
        .await?
        .rename(&from, &to)
        .await
        .map_err(map_fs)
}

/// Result of [`fs_move`].
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FsMoveResult {
    /// Number of entries moved.
    pub moved: u32,
    /// Sources left in place (already in the folder, or a skipped name conflict).
    pub skipped: Vec<String>,
    /// `path: error` for every source that could not be moved.
    pub failed: Vec<String>,
}

/// Moves `paths` into directory `to_dir` on one file system (drag and drop within a pane).
/// `conflict` is `"keepBoth"` (rename to `name (1)`) or anything else to skip existing names.
/// Refuses, before moving anything, to move a folder into itself or one of its subfolders.
#[tauri::command]
#[specta::specta]
pub async fn fs_move(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    paths: Vec<String>,
    to_dir: String,
    conflict: String,
) -> CmdResult<FsMoveResult> {
    let fs = files.fs(&app, &source).await?;
    let policy = if conflict == "keepBoth" {
        MoveConflict::KeepBoth
    } else {
        MoveConflict::Skip
    };
    let report = move_into(&*fs, &paths, &to_dir, policy)
        .await
        .map_err(|e| match e {
            sftp_engine::FsError::Unsupported(m) => CmdError::invalid(m),
            e => map_fs(e),
        })?;
    Ok(FsMoveResult {
        moved: u32::try_from(report.moved.len()).unwrap_or(u32::MAX),
        skipped: report.skipped,
        failed: report
            .failed
            .into_iter()
            .map(|(p, e)| format!("{p}: {e}"))
            .collect(),
    })
}

/// Changes Unix permissions.
#[tauri::command]
#[specta::specta]
pub async fn fs_chmod(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
    mode: u32,
) -> CmdResult<()> {
    if mode > 0o7777 {
        return Err(CmdError::invalid("invalid mode"));
    }
    files
        .fs(&app, &source)
        .await?
        .chmod(&path, mode)
        .await
        .map_err(map_fs)
}

/// Deletes a file or (recursively, never following symlinks) a directory.
#[tauri::command]
#[specta::specta]
pub async fn fs_remove(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
    recursive: bool,
) -> CmdResult<()> {
    let fs = files.fs(&app, &source).await?;
    let meta = fs.lstat(&path).await.map_err(map_fs)?;
    if meta.kind == EntryKind::Dir {
        if recursive {
            fs.remove_dir_recursive(&path, sftp_engine::RemoveLimits::default())
                .await
                .map_err(map_fs)?;
        } else {
            fs.remove_dir(&path).await.map_err(map_fs)?;
        }
    } else {
        fs.remove_file(&path).await.map_err(map_fs)?;
    }
    Ok(())
}

/// Extensions of remote files handed to the default application: text, source and config
/// files (and images/PDFs) whose usual handlers do not run them. Anything else goes to a
/// plain text editor or is refused (see [`remote_opener`]).
const DEFAULT_HANDLER_EXTENSIONS: &str = "txt text md markdown rst adoc org log csv tsv json \
    jsonc json5 ndjson yaml yml toml ini cfg conf cnf env properties xml xsd diff patch sql tf \
    tfvars hcl nix lock service socket timer mount c h cc cpp cxx hpp hh rs go java kt kts swift \
    cs ts tsx jsx css scss sass less vue svelte lua r dart scala ex exs erl hs ml zig proto \
    graphql gradle cmake mk tex bib png jpg jpeg gif webp bmp pdf";

/// Scripts and markup the Linux desktop opens in an editor or browser, but Windows or macOS
/// may run (`.js` with Windows Script Host, `.py` with the Python launcher, ...).
#[cfg(target_os = "linux")]
const LINUX_TEXT_EXTENSIONS: &str =
    "sh bash zsh fish py pl pm rb php js mjs cjs ps1 psm1 html htm svg";

/// How the local copy of a remote file is opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Opener {
    /// The system's default application for the type.
    Default,
    /// A plain text editor (Notepad, `open -t`), which never runs the file.
    PlainText,
}

/// Picks how to open a remote file named `name`, or `None` when it must not be opened. The
/// server chooses the name, so `deploy.bat`, `x.hta` or `y.desktop` must never reach a
/// handler that runs them.
fn remote_opener(name: &str) -> Option<Opener> {
    let ext = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => ext.to_ascii_lowercase(),
        // `.bashrc`, `.cmd`: Windows and macOS take the whole name as the extension, so
        // `.cmd` or `.js` would run like `x.cmd`. The Linux desktop goes by the content,
        // except for launchers it recognises by name.
        Some((_, ext)) => {
            let ext = ext.to_ascii_lowercase();
            if cfg!(any(windows, target_os = "macos")) {
                ext
            } else if matches!(ext.as_str(), "desktop" | "appimage") {
                return None;
            } else {
                return Some(Opener::Default);
            }
        }
        // `Makefile`: no extension.
        None => return Some(Opener::Default),
    };
    if DEFAULT_HANDLER_EXTENSIONS
        .split_whitespace()
        .any(|e| e == ext)
    {
        return Some(Opener::Default);
    }
    #[cfg(target_os = "linux")]
    if LINUX_TEXT_EXTENSIONS.split_whitespace().any(|e| e == ext) {
        return Some(Opener::Default);
    }
    cfg!(any(windows, target_os = "macos")).then_some(Opener::PlainText)
}

/// Opens the local copy of a remote file with `opener`.
fn open_remote_copy(app: &AppHandle, local: &str, opener: Opener) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    if opener == Opener::Default {
        return app
            .opener()
            .open_path(local, None::<&str>)
            .map_err(|e| CmdError::internal(e.to_string()));
    }
    #[cfg(windows)]
    let mut cmd = {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut c = std::process::Command::new(
            std::path::Path::new(&root)
                .join("System32")
                .join("notepad.exe"),
        );
        c.arg(local);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("/usr/bin/open");
        c.arg("-t").arg("--").arg(local);
        c
    };
    #[cfg(any(windows, target_os = "macos"))]
    {
        cmd.spawn()
            .map(drop)
            .map_err(|e| CmdError::internal(e.to_string()))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = local;
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "no plain text editor",
        ))
    }
}

/// How often edit sessions check their local copy for changes.
const EDIT_POLL: Duration = Duration::from_secs(2);
/// An edit session whose local copy has nothing left to upload and was last written this long
/// ago is closed (its temp folder removed): the editor has most likely been closed.
const EDIT_IDLE: Duration = Duration::from_hours(24);

#[derive(Debug, PartialEq, Eq)]
enum EditCheck {
    Modified,
    Unchanged,
    /// The local copy is gone, or idle with nothing to upload: the session can be closed.
    Expired,
}

async fn edit_check(s: &EditSession) -> EditCheck {
    let modified_at = match tokio::fs::metadata(s.local_path()).await {
        Ok(m) => m.modified().ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return EditCheck::Expired,
        Err(_) => return EditCheck::Unchanged,
    };
    match s.is_modified().await {
        Ok(true) => EditCheck::Modified,
        Ok(false) => {
            let idle = modified_at
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|d| d >= EDIT_IDLE);
            if idle {
                EditCheck::Expired
            } else {
                EditCheck::Unchanged
            }
        }
        Err(_) => EditCheck::Unchanged,
    }
}

/// Opens a file in the default local application. Remote files are downloaded to a private
/// temp folder and watched; when they change an `sftp://edited` event offers to upload them.
/// Remote files that are not text, source or config files open in a plain text editor
/// (Windows, macOS) or are refused (elsewhere), so a server cannot make this run a program.
#[tauri::command]
#[specta::specta]
pub async fn fs_edit(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let (local, opener) = match &source {
        FsSource::Local => {
            return app
                .opener()
                .open_path(path, None::<&str>)
                .map_err(|e| CmdError::internal(e.to_string()));
        }
        FsSource::Remote { .. } | FsSource::Session { .. } | FsSource::Container { .. } => {
            let file_name = sftp_engine::path::remote_file_name(&path).unwrap_or_default();
            let opener = remote_opener(&file_name).ok_or_else(|| {
                CmdError::new(
                    ErrorCode::Unsupported,
                    format!(
                        "{file_name} is not a text file. Download it to open it with another app."
                    ),
                )
            })?;
            let fs = files.fs(&app, &source).await?;
            let session = EditSession::open(fs, &path).await.map_err(map_fs)?;
            let local = session.local_path().to_string_lossy().into_owned();
            let edit_id = uuid::Uuid::now_v7().to_string();
            let name = path.rsplit('/').next().unwrap_or(&path).to_owned();
            let session = Arc::new(tokio::sync::Mutex::new(session));
            files.edits.lock().insert(edit_id.clone(), session);
            let edits = files.edits.clone();
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut notified = false;
                loop {
                    tokio::time::sleep(EDIT_POLL).await;
                    // Removed on vault lock or when it expired.
                    let Some(session) = edits.lock().get(&edit_id).cloned() else {
                        break;
                    };
                    let check = {
                        let s = session.lock().await;
                        edit_check(&s).await
                    };
                    let modified = match check {
                        EditCheck::Modified => true,
                        EditCheck::Unchanged => false,
                        EditCheck::Expired => {
                            edits.lock().remove(&edit_id);
                            break;
                        }
                    };
                    if modified && !notified {
                        let _ = app2.emit(
                            EDIT_EVENT,
                            EditedFile {
                                edit_id: edit_id.clone(),
                                name: name.clone(),
                            },
                        );
                        notified = true;
                    } else if !modified {
                        notified = false;
                    }
                }
            });
            (local, opener)
        }
    };
    open_remote_copy(&app, &local, opener)
}

/// Uploads a locally edited remote file.
#[tauri::command]
#[specta::specta]
pub async fn fs_upload_edit(
    files: State<'_, FilesState>,
    edit_id: String,
    force: bool,
) -> CmdResult<()> {
    let session = files
        .edits
        .lock()
        .get(&edit_id)
        .cloned()
        .ok_or_else(|| CmdError::not_found("edit session expired"))?;
    let mut s = session.lock().await;
    if force {
        s.upload_force().await
    } else {
        s.upload().await
    }
    .map_err(map_fs)
}

/// Downloads a remote file into the Downloads folder (via the transfer queue).
#[tauri::command]
#[specta::specta]
pub async fn fs_download(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
) -> CmdResult<String> {
    let dir = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| std::path::PathBuf::from(h).join("Downloads"))
        .filter(|p| p.is_dir())
        .unwrap_or_else(std::env::temp_dir);
    let dir = dir.to_string_lossy().into_owned();
    let ids = transfer_start(
        app,
        files,
        source,
        vec![path],
        FsSource::Local,
        dir.clone(),
        "keepBoth".into(),
    )
    .await?;
    Ok(ids.into_iter().next().unwrap_or(dir))
}

/// Queues a copy of `paths` from `from` into directory `to_dir` on `to`.
#[tauri::command]
#[specta::specta]
pub async fn transfer_start(
    app: AppHandle,
    files: State<'_, FilesState>,
    from: FsSource,
    paths: Vec<String>,
    to: FsSource,
    to_dir: String,
    conflict: String,
) -> CmdResult<Vec<String>> {
    let src = files.fs(&app, &from).await?;
    let dst = files.fs(&app, &to).await?;
    let conflict = match conflict.as_str() {
        "overwrite" => ConflictPolicy::Overwrite,
        "skip" => ConflictPolicy::Skip,
        // Without an interactive resolver, "ask" keeps both copies (never loses data).
        _ => ConflictPolicy::KeepBoth,
    };
    let mut ids = Vec::new();
    for p in paths {
        let name = src
            .file_name(&p)
            .ok_or_else(|| CmdError::invalid("invalid path"))?;
        let dest = dst.join(&to_dir, &name).map_err(map_fs)?;
        let id = files.queue.enqueue(TransferRequest {
            source: src.clone(),
            source_path: p,
            destination: dst.clone(),
            destination_path: dest,
            options: TransferOptions {
                conflict,
                ..TransferOptions::default()
            },
        });
        files
            .endpoints
            .lock()
            .insert(id.to_string(), (place_key(&from), place_key(&to)));
        ids.push(id.to_string());
    }
    Ok(ids)
}

/// Names where `source`'s files are, for the UI to match transfers to the explorers showing
/// them: `local`, `host:<id>`, `session:<id>` or `container:<key>` (the key the UI computes
/// too, see `containers::container_key`).
fn place_key(source: &FsSource) -> String {
    match source {
        FsSource::Local => "local".to_owned(),
        FsSource::Remote { host_id } => format!("host:{host_id}"),
        FsSource::Session { session_id } => format!("session:{session_id}"),
        FsSource::Container { place, container } => format!(
            "container:{}",
            crate::commands::containers::container_key(place, container)
        ),
    }
}

/// Lists queued, running and finished transfers.
#[tauri::command]
#[specta::specta]
pub fn transfer_list(files: State<'_, FilesState>) -> Vec<Transfer> {
    let endpoints = files.endpoints.lock();
    let mut list = files.transfers.lock().clone();
    for t in &mut list {
        if let Some((from, to)) = endpoints.get(&t.id) {
            t.from_place.clone_from(from);
            t.to_place.clone_from(to);
        }
    }
    list
}

/// Cancels a transfer.
#[tauri::command]
#[specta::specta]
pub fn transfer_cancel(files: State<'_, FilesState>, id: String) -> CmdResult<()> {
    let id: u64 = id
        .parse()
        .map_err(|_| CmdError::invalid("invalid transfer id"))?;
    files.queue.cancel(id);
    Ok(())
}

/// Removes finished transfers from the list.
#[tauri::command]
#[specta::specta]
pub fn transfer_clear_finished(files: State<'_, FilesState>) {
    transfer_clear_finished_in(&files);
}

fn transfer_clear_finished_in(files: &FilesState) {
    files.queue.prune_finished();
    let mut list = files.transfers.lock();
    list.retain(|t| {
        matches!(
            t.state,
            TransferState::Queued | TransferState::Running | TransferState::Paused
        )
    });
    files
        .endpoints
        .lock()
        .retain(|id, _| list.iter().any(|t| &t.id == id));
    drop(list);
    (files.changed)();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn edit_sessions_expire_when_the_copy_is_gone_or_idle() {
        let dir = tempfile::tempdir().expect("ok");
        let remote = dir.path().join("remote.txt");
        std::fs::write(&remote, "a").expect("ok");
        let open = || async {
            EditSession::open_in(Arc::new(Local), &remote.to_string_lossy(), dir.path(), 1024)
                .await
                .expect("ok")
        };

        let s = open().await;
        assert_eq!(edit_check(&s).await, EditCheck::Unchanged);
        std::fs::write(s.local_path(), "b").expect("ok");
        assert_eq!(edit_check(&s).await, EditCheck::Modified);
        // Unsaved changes keep the session however old the copy is.
        let old = std::time::SystemTime::now() - EDIT_IDLE - Duration::from_mins(1);
        let f = std::fs::File::options()
            .write(true)
            .open(s.local_path())
            .expect("ok");
        f.set_modified(old).expect("ok");
        drop(f);
        assert_eq!(edit_check(&s).await, EditCheck::Modified);
        std::fs::remove_file(s.local_path()).expect("ok");
        assert_eq!(edit_check(&s).await, EditCheck::Expired);

        let s = open().await;
        let f = std::fs::File::options()
            .write(true)
            .open(s.local_path())
            .expect("ok");
        f.set_modified(old).expect("ok");
        drop(f);
        assert_eq!(edit_check(&s).await, EditCheck::Expired);
    }

    #[test]
    fn queue_events_tell_state_changes_but_not_progress() {
        let mut list = Vec::new();
        let queued = TransferEvent::Queued {
            id: 7,
            source_path: "/a/b.txt".into(),
            destination_path: "/c/b.txt".into(),
        };
        assert!(apply_event(&mut list, queued));
        assert_eq!(list[0].name, "b.txt");
        assert_eq!(list[0].state, TransferState::Queued);
        let started = TransferEvent::Started {
            id: 7,
            bytes_total: 10,
            files_total: 1,
        };
        assert!(apply_event(&mut list, started));
        assert_eq!(list[0].state, TransferState::Running);
        let progress = TransferEvent::Progress(sftp_engine::TransferProgress {
            id: 7,
            current_file: "/c/b.txt".into(),
            bytes_done: 5,
            bytes_total: 10,
            files_done: 0,
            files_total: 1,
            bytes_per_second: 1.0,
            eta: None,
        });
        assert!(!apply_event(&mut list, progress));
        assert!((list[0].done - 5.0).abs() < f64::EPSILON);
        let file = TransferEvent::FileCompleted {
            id: 7,
            path: "/c/b.txt".into(),
        };
        assert!(!apply_event(&mut list, file));
        let failed = TransferEvent::Failed {
            id: 7,
            error: "gone".into(),
        };
        assert!(apply_event(&mut list, failed));
        assert_eq!(list[0].state, TransferState::Failed);
        assert_eq!(list[0].error.as_deref(), Some("gone"));
    }

    #[test]
    fn tells_when_a_transfer_is_queued_lands_and_is_cleared() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = tempfile::tempdir().expect("temporary folder");
        let src = dir.path().join("from.txt");
        std::fs::write(&src, b"hello").expect("source file");
        let told = Arc::new(AtomicUsize::new(0));
        let n = told.clone();
        let files = FilesState::new(move || {
            n.fetch_add(1, Ordering::SeqCst);
        });
        let local: Arc<dyn FileSystem> = Arc::new(Local);
        let id = tauri::async_runtime::block_on(async {
            let id = files.queue.enqueue(TransferRequest {
                source: local.clone(),
                source_path: src.to_string_lossy().into_owned(),
                destination: local.clone(),
                destination_path: dir.path().join("to.txt").to_string_lossy().into_owned(),
                options: TransferOptions::default(),
            });
            files.queue.wait(id).await;
            id
        });
        // The list (and the notice) follow the queue's events on their own task.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while files.transfers.lock().first().map(|t| t.state) != Some(TransferState::Done)
            || told.load(Ordering::SeqCst) == 0
        {
            assert!(
                std::time::Instant::now() < deadline,
                "transfer {id} never landed"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        let before = told.load(Ordering::SeqCst);
        transfer_clear_finished_in(&files);
        assert!(files.transfers.lock().is_empty());
        // (A notice for the landing may still arrive late, hence at least.)
        assert!(told.load(Ordering::SeqCst) > before);
    }

    #[test]
    fn modes_render_like_ls() {
        assert_eq!(mode_string(0o755, FileKind::Dir), "drwxr-xr-x");
        assert_eq!(mode_string(0o640, FileKind::File), "-rw-r-----");
        assert_eq!(mode_string(0o777, FileKind::Symlink), "lrwxrwxrwx");
    }

    #[test]
    fn remote_files_never_reach_a_handler_that_runs_them() {
        for name in ["notes.txt", "app.CONF", "main.rs", "Makefile", ".json"] {
            assert_eq!(remote_opener(name), Some(Opener::Default), "{name}");
        }
        // A name that is only an extension is that type on Windows and macOS.
        let dotfile = if cfg!(any(windows, target_os = "macos")) {
            Some(Opener::PlainText)
        } else {
            Some(Opener::Default)
        };
        for name in [".bashrc", ".cmd", ".js", ".hta", ".lnk"] {
            assert_eq!(remote_opener(name), dotfile, "{name}");
        }
        #[cfg(target_os = "linux")]
        assert_eq!(remote_opener(".desktop"), None);
        let fallback = cfg!(any(windows, target_os = "macos")).then_some(Opener::PlainText);
        for name in [
            "deploy.bat",
            "x.hta",
            "y.lnk",
            "z.scr",
            "run.command",
            "app.desktop",
            "a.exe",
            "b.jar",
            "c.vbs",
            "Tool.app",
            "notes.txt.cmd",
        ] {
            assert_eq!(remote_opener(name), fallback, "{name}");
        }
        #[cfg(target_os = "linux")]
        assert_eq!(remote_opener("build.sh"), Some(Opener::Default));
        #[cfg(not(target_os = "linux"))]
        assert_eq!(remote_opener("build.py"), fallback);
    }
}
