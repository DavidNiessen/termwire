// SPDX-License-Identifier: GPL-3.0-or-later
//! File contents for the built-in editor and viewers: stat and resolve paths (from a terminal's
//! working directory, `~/…`), read text with its encoding, save atomically without overwriting
//! changes made elsewhere, and read byte ranges (hex view, large files).
//!
//! Saves larger than one IPC message (the isolation hook caps messages from the UI at 8 MiB)
//! are sent in pieces with [`fs_stage_text`] first.

use crate::commands::files::{FileEntry, FilesState, FsSource, entry, map_fs};
use crate::error::{CmdError, CmdResult, ErrorCode};
use base64::Engine as _;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sftp_engine::{Entry, EntryKind, Expect, FileSystem, FsKind, Stamp, TextEncoding, text};
use specta::Type;
use std::collections::VecDeque;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

/// Text files larger than this are not loaded into the editor (they open in the hex view).
const MAX_TEXT_BYTES: u64 = 64 * 1024 * 1024;
/// Most bytes one [`fs_read_range`] call returns.
const MAX_RANGE_BYTES: u32 = 1024 * 1024;
/// Most text staged for one save, and how many staged saves are kept at once.
const MAX_STAGED_BYTES: usize = 96 * 1024 * 1024;
const MAX_STAGES: usize = 4;
/// The `encoding` of [`SaveRequest`] for binary content: `text` is base64.
pub const BINARY_ENCODING: &str = "base64";

/// Text staged by [`fs_stage_text`] for a following [`fs_write_text`].
#[derive(Default)]
pub struct EditorState {
    stages: Mutex<VecDeque<(String, String)>>,
}

impl EditorState {
    /// Drops staged text (on vault lock).
    pub fn reset(&self) {
        self.stages.lock().clear();
    }
}

/// A file read for the editor.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    /// The file's path (as asked for).
    pub path: String,
    /// The content; `None` for binary files and files over the limit.
    pub text: Option<String>,
    /// `utf8`, `utf8bom`, `utf16le`, `utf16be` or `windows1252`.
    pub encoding: String,
    pub binary: bool,
    pub too_large: bool,
    pub size: f64,
    pub modified: Option<f64>,
    /// Opaque size + modification time, passed back to [`fs_write_text`] to detect changes
    /// made elsewhere.
    pub version: String,
}

/// What a save expects at the destination.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SaveMode {
    /// A new file: fails with `conflict` if one exists.
    New,
    /// The file as it was read (`version` of [`TextFile`]): fails with `conflict` if it changed
    /// or was deleted since.
    Unchanged { version: String },
    /// Create or overwrite.
    Overwrite,
}

/// Result of a save.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFile {
    pub size: f64,
    pub modified: Option<f64>,
    pub version: String,
}

fn version_of(size: u64, modified: Option<SystemTime>) -> String {
    match modified.and_then(|t| t.duration_since(UNIX_EPOCH).ok()) {
        Some(d) => format!("{size}:{}.{:09}", d.as_secs(), d.subsec_nanos()),
        None => format!("{size}:"),
    }
}

fn stamp_of(version: &str) -> CmdResult<Stamp> {
    let bad = || CmdError::invalid("invalid file version");
    let (size, time) = version.split_once(':').ok_or_else(bad)?;
    let size = size.parse::<u64>().map_err(|_| bad())?;
    let modified = if time.is_empty() {
        None
    } else {
        let (secs, nanos) = time.split_once('.').ok_or_else(bad)?;
        let d = Duration::new(
            secs.parse().map_err(|_| bad())?,
            nanos.parse().map_err(|_| bad())?,
        );
        Some(UNIX_EPOCH + d)
    };
    Ok(Stamp { size, modified })
}

fn millis(t: Option<SystemTime>) -> Option<f64> {
    t.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
}

fn saved(e: &Entry) -> SavedFile {
    SavedFile {
        size: e.size as f64,
        modified: millis(e.modified),
        version: version_of(e.size, e.modified),
    }
}

/// Whether `path` is absolute on `fs`.
fn is_absolute(fs: &dyn FileSystem, path: &str) -> bool {
    match fs.kind() {
        FsKind::Local => std::path::Path::new(path).is_absolute(),
        FsKind::Remote => path.starts_with('/'),
    }
}

/// `path` made absolute: `~` and `~/…` from the home directory, relative paths from `base`.
async fn absolute(fs: &dyn FileSystem, base: Option<&str>, path: &str) -> CmdResult<String> {
    let sep = if fs.kind() == FsKind::Local && cfg!(windows) {
        '\\'
    } else {
        '/'
    };
    if path == "~" {
        return fs.home().await.map_err(map_fs);
    }
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        let home = fs.home().await.map_err(map_fs)?;
        return Ok(format!("{}{sep}{rest}", home.trim_end_matches(['/', '\\'])));
    }
    if is_absolute(fs, path) {
        return Ok(path.to_owned());
    }
    let base = match base {
        Some(b) if !b.is_empty() => b.to_owned(),
        _ => fs.home().await.map_err(map_fs)?,
    };
    Ok(format!("{}{sep}{path}", base.trim_end_matches(['/', '\\'])))
}

/// Metadata of `path` (symlinks followed).
#[tauri::command]
#[specta::specta]
pub async fn fs_stat(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
) -> CmdResult<FileEntry> {
    let fs = files.fs(&app, &source).await?;
    let mut e = fs.stat(&path).await.map_err(map_fs)?;
    e.path.clone_from(&path);
    Ok(entry(e))
}

/// Resolves `path` as typed in a terminal (relative to `base`, `~/…`) to an existing entry
/// with a canonical path; `None` if nothing is there.
#[tauri::command]
#[specta::specta]
pub async fn fs_resolve(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    base: Option<String>,
    path: String,
) -> CmdResult<Option<FileEntry>> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Ok(None);
    }
    let fs = files.fs(&app, &source).await?;
    let abs = absolute(&*fs, base.as_deref(), &path).await?;
    // Terminal output names the path: on Windows, resolving `\\host\share\…` connects to that
    // host and signs in with the user's Windows credentials. Only the WSL shares the app makes
    // for WSL terminals are local.
    if matches!(source, FsSource::Local)
        && cfg!(windows)
        && crate::commands::data::is_unc_or_device_path(&abs)
        && !crate::commands::complete::is_wsl_unc(&abs)
    {
        return Ok(None);
    }
    let canonical = match fs.canonicalize(&abs).await {
        Ok(p) => p,
        Err(sftp_engine::FsError::NotFound(_)) => return Ok(None),
        Err(e) => return Err(map_fs(e)),
    };
    match fs.stat(&canonical).await {
        Ok(mut e) => {
            e.path = canonical;
            Ok(Some(entry(e)))
        }
        Err(sftp_engine::FsError::NotFound(_)) => Ok(None),
        Err(e) => Err(map_fs(e)),
    }
}

/// Reads a file for the editor: text with its encoding, or only metadata for binary files and
/// files larger than `max_bytes` (default and cap: 64 MiB).
#[tauri::command]
#[specta::specta]
pub async fn fs_read_text(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
    max_bytes: Option<f64>,
) -> CmdResult<TextFile> {
    let fs = files.fs(&app, &source).await?;
    let max = max_bytes.map_or(MAX_TEXT_BYTES, |m| (m.max(0.0) as u64).min(MAX_TEXT_BYTES));
    let meta = fs.stat(&path).await.map_err(map_fs)?;
    if meta.kind == EntryKind::Dir {
        return Err(CmdError::invalid(format!("{path} is a folder")));
    }
    let base = TextFile {
        path: path.clone(),
        text: None,
        encoding: TextEncoding::Utf8.id().to_owned(),
        binary: false,
        too_large: false,
        size: meta.size as f64,
        modified: millis(meta.modified),
        version: version_of(meta.size, meta.modified),
    };
    if meta.size > max {
        return Ok(TextFile {
            too_large: true,
            ..base
        });
    }
    let content = match sftp_engine::read_file(&*fs, &path, max).await {
        Ok(c) => c,
        Err(sftp_engine::FsError::LimitExceeded(_)) => {
            return Ok(TextFile {
                too_large: true,
                ..base
            });
        }
        Err(e) => return Err(map_fs(e)),
    };
    let version = version_of(content.entry.size, content.entry.modified);
    let size = content.entry.size as f64;
    let modified = millis(content.entry.modified);
    Ok(match text::decode(&content.bytes) {
        Some((text, enc)) => TextFile {
            text: Some(text),
            encoding: enc.id().to_owned(),
            size,
            modified,
            version,
            ..base
        },
        None => TextFile {
            binary: true,
            size,
            modified,
            version,
            ..base
        },
    })
}

/// Stages a piece of a large save; returns the stage id to pass on (`stage` = `None` starts a
/// new one). [`fs_write_text`] with `staged` puts the staged pieces before its own `text`.
#[tauri::command]
#[specta::specta]
pub fn fs_stage_text(
    editor: State<'_, EditorState>,
    stage: Option<String>,
    text: String,
) -> CmdResult<String> {
    let mut stages = editor.stages.lock();
    if let Some(id) = stage {
        let (_, buf) = stages
            .iter_mut()
            .find(|(i, _)| *i == id)
            .ok_or_else(|| CmdError::not_found("the staged save expired"))?;
        if buf.len() + text.len() > MAX_STAGED_BYTES {
            return Err(CmdError::invalid("the file is too large to save"));
        }
        buf.push_str(&text);
        return Ok(id);
    }
    let id = uuid::Uuid::now_v7().to_string();
    if stages.len() >= MAX_STAGES {
        stages.pop_front();
    }
    stages.push_back((id.clone(), text));
    Ok(id)
}

/// A save for [`fs_write_text`].
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    pub source: FsSource,
    pub path: String,
    pub text: String,
    /// An encoding id of [`TextFile::encoding`], or `base64` when `text` (with the staged
    /// pieces) is binary content in base64.
    pub encoding: String,
    pub mode: SaveMode,
    /// A stage of [`fs_stage_text`] whose text goes before `text`.
    pub staged: Option<String>,
}

/// Saves a file atomically (part file + rename), in its encoding.
#[tauri::command]
#[specta::specta]
pub async fn fs_write_text(
    app: AppHandle,
    files: State<'_, FilesState>,
    editor: State<'_, EditorState>,
    request: SaveRequest,
) -> CmdResult<SavedFile> {
    let SaveRequest {
        source,
        path,
        text,
        encoding,
        mode,
        staged,
    } = request;
    let full = match staged {
        Some(id) => {
            let mut stages = editor.stages.lock();
            let i = stages
                .iter()
                .position(|(s, _)| *s == id)
                .ok_or_else(|| CmdError::not_found("the staged save expired"))?;
            let (_, mut buf) = stages.remove(i).unwrap_or_default();
            buf.push_str(&text);
            buf
        }
        None => text,
    };
    let bytes = if encoding == BINARY_ENCODING {
        // Binary content (an edited image), base64-encoded to cross IPC.
        base64::engine::general_purpose::STANDARD
            .decode(full.as_bytes())
            .map_err(|_| CmdError::invalid("invalid base64 content"))?
    } else {
        let enc = TextEncoding::from_id(&encoding)
            .ok_or_else(|| CmdError::invalid(format!("unknown encoding {encoding}")))?;
        text::encode(&full, enc).map_err(map_fs)?
    };
    let expect = match mode {
        SaveMode::New => Expect::New,
        SaveMode::Unchanged { version } => Expect::Unchanged(stamp_of(&version)?),
        SaveMode::Overwrite => Expect::Any,
    };
    let fs = files.fs(&app, &source).await?;
    let e = sftp_engine::write_atomic(&*fs, &path, &bytes, expect)
        .await
        .map_err(|e| match e {
            sftp_engine::FsError::RemoteChanged(p) => CmdError::new(
                ErrorCode::Conflict,
                format!("{p} was changed by another program since it was opened"),
            ),
            e => map_fs(e),
        })?;
    Ok(saved(&e))
}

/// Up to `length` bytes (at most 1 MiB) of `path` from `offset`, base64-encoded.
#[tauri::command]
#[specta::specta]
pub async fn fs_read_range(
    app: AppHandle,
    files: State<'_, FilesState>,
    source: FsSource,
    path: String,
    offset: f64,
    length: u32,
) -> CmdResult<String> {
    if !(offset.is_finite() && offset >= 0.0) {
        return Err(CmdError::invalid("invalid offset"));
    }
    let fs = files.fs(&app, &source).await?;
    let bytes = sftp_engine::read_range(
        &*fs,
        &path,
        offset as u64,
        u64::from(length.min(MAX_RANGE_BYTES)),
    )
    .await
    .map_err(map_fs)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Files larger than this are left out of [`fs_read_lines`] (previews of usages).
const MAX_PREVIEW_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// Files [`fs_read_lines`] reads at once.
const PREVIEW_READERS: usize = 16;
/// Most files one [`fs_read_lines`] call reads.
const MAX_PREVIEW_FILES: usize = 5_000;

/// Lines wanted from one file on this device.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinesRequest {
    pub path: String,
    /// 0-based line numbers.
    pub lines: Vec<u32>,
}

/// Lines read from one file for [`fs_read_lines`].
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileLines {
    pub path: String,
    /// The lines asked for, in the order asked, without their line break; `None` past the end.
    pub lines: Vec<Option<String>>,
    /// Why the file could not be read (then `lines` is empty).
    pub error: Option<String>,
}

/// The lines `wanted` (0-based) of `text`, without line breaks (`\r\n` or `\n`).
fn pick_lines(text: &str, wanted: &[u32]) -> Vec<Option<String>> {
    let all: Vec<&str> = text
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    wanted
        .iter()
        .map(|&n| all.get(n as usize).map(|l| (*l).to_owned()))
        .collect()
}

/// Reads the lines of one file for [`fs_read_lines`].
fn read_lines_of(req: LinesRequest) -> FileLines {
    let fail = |error: String| FileLines {
        path: req.path.clone(),
        lines: Vec::new(),
        error: Some(error),
    };
    let meta = match std::fs::metadata(&req.path) {
        Ok(m) => m,
        Err(e) => return fail(e.to_string()),
    };
    if !meta.is_file() {
        return fail(format!("{} is not a file", req.path));
    }
    if meta.len() > MAX_PREVIEW_FILE_BYTES {
        return fail(format!("{} is too large", req.path));
    }
    let bytes = match std::fs::read(&req.path) {
        Ok(b) => b,
        Err(e) => return fail(e.to_string()),
    };
    match text::decode(&bytes) {
        Some((text, _)) => FileLines {
            lines: pick_lines(&text, &req.lines),
            path: req.path,
            error: None,
        },
        None => fail(format!("{} is not text", req.path)),
    }
}

/// Lines of many files on this device at once, for previews of places in them (the usages of
/// a symbol, the declarations to choose from): one call instead of reading every file whole.
/// Files are read in parallel and decoded as the editor reads them; a file that cannot be read
/// comes back with its `error`.
#[tauri::command]
#[specta::specta]
pub async fn fs_read_lines(requests: Vec<LinesRequest>) -> CmdResult<Vec<FileLines>> {
    use futures::StreamExt as _;
    if requests.len() > MAX_PREVIEW_FILES {
        return Err(CmdError::invalid(format!(
            "at most {MAX_PREVIEW_FILES} files at once"
        )));
    }
    let read = futures::stream::iter(requests.into_iter().enumerate().map(|(i, req)| async move {
        let path = req.path.clone();
        let lines = tokio::task::spawn_blocking(move || read_lines_of(req))
            .await
            .unwrap_or_else(|e| FileLines {
                path,
                lines: Vec::new(),
                error: Some(e.to_string()),
            });
        (i, lines)
    }))
    .buffer_unordered(PREVIEW_READERS)
    .collect::<Vec<_>>()
    .await;
    let mut out = read;
    out.sort_by_key(|(i, _)| *i);
    Ok(out.into_iter().map(|(_, l)| l).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_lines_without_their_breaks() {
        let text = "a\r\nb\nc";
        assert_eq!(
            pick_lines(text, &[2, 0, 5, 1]),
            vec![
                Some("c".to_owned()),
                Some("a".to_owned()),
                None,
                Some("b".to_owned())
            ]
        );
    }

    #[tokio::test]
    async fn reads_lines_of_many_files_in_the_order_asked() {
        let dir = tempfile::tempdir().expect("tempdir");
        let a = dir.path().join("a.kt");
        let b = dir.path().join("b.kt");
        std::fs::write(&a, "\u{feff}fun a()\nval x = 1\n").expect("write a");
        std::fs::write(&b, [0xff, 0xfe, b'h', 0, b'i', 0]).expect("write b");
        let missing = dir.path().join("missing.kt");
        let req = |p: &std::path::Path, lines: Vec<u32>| LinesRequest {
            path: p.to_string_lossy().into_owned(),
            lines,
        };
        let got = fs_read_lines(vec![
            req(&b, vec![0]),
            req(&missing, vec![0]),
            req(&a, vec![1, 0]),
        ])
        .await
        .expect("read");
        assert_eq!(got[0].lines, vec![Some("hi".to_owned())]);
        assert!(got[1].error.is_some() && got[1].lines.is_empty());
        assert_eq!(
            got[2].lines,
            vec![Some("val x = 1".to_owned()), Some("fun a()".to_owned())]
        );
        assert_eq!(got[2].path, a.to_string_lossy());
    }

    #[test]
    fn versions_round_trip_exactly() {
        let t = UNIX_EPOCH + Duration::new(1_700_000_000, 123_456_789);
        let v = version_of(42, Some(t));
        assert_eq!(
            stamp_of(&v).expect("parse"),
            Stamp {
                size: 42,
                modified: Some(t)
            }
        );
        assert_eq!(
            stamp_of(&version_of(7, None)).expect("parse"),
            Stamp {
                size: 7,
                modified: None
            }
        );
        assert!(stamp_of("nonsense").is_err());
        assert!(stamp_of("1:x.y").is_err());
    }

    #[tokio::test]
    async fn resolves_relative_and_home_paths() {
        let fs = sftp_engine::Local;
        let home = fs.home().await.expect("home");
        let sep = std::path::MAIN_SEPARATOR;
        assert_eq!(absolute(&fs, None, "~").await.expect("abs"), home);
        assert_eq!(
            absolute(&fs, None, "~/x.txt").await.expect("abs"),
            format!("{}{sep}x.txt", home.trim_end_matches(['/', '\\']))
        );
        let base = std::env::temp_dir().to_string_lossy().into_owned();
        let rel = absolute(&fs, Some(&base), "a.txt").await.expect("abs");
        assert!(rel.ends_with("a.txt") && rel.starts_with(base.trim_end_matches(['/', '\\'])));
        let abs = std::env::temp_dir().join("b.txt");
        let abs = abs.to_string_lossy();
        assert_eq!(
            absolute(&fs, Some("/elsewhere"), &abs).await.expect("abs"),
            abs
        );
    }
}
