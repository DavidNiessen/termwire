// SPDX-License-Identifier: GPL-3.0-or-later
//! Encrypted session logs (asciicast v2) and command history.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use session_log::{LogId, LogMetadata, LogReader};
use specta::Type;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager as _, State};

pub const LOG_INDEX: &str = "logIndex";
pub const LOG_KEY_PURPOSE: &str = "session-log";
pub const HISTORY: &str = "history";
/// [`crate::commands::entities::VaultChanged`] kind for changes to the session log index.
pub const LOG_CHANGED_KIND: &str = "log";

/// Tells every window that the list of session logs (or a log's metadata) changed, so the
/// Logs view refreshes.
pub fn notify_changed(app: &AppHandle) {
    use tauri::Emitter as _;
    let _ = app.emit(
        crate::commands::entities::VAULT_CHANGED,
        crate::commands::entities::VaultChanged {
            kind: LOG_CHANGED_KIND.to_owned(),
        },
    );
}

/// Name of the settings document holding the command history of `host_id` (or the history
/// of sessions without a saved host).
pub fn history_doc(host_id: Option<core_model::HostId>) -> String {
    host_id.map_or_else(|| HISTORY.to_owned(), |h| format!("{HISTORY}-{h}"))
}

/// Reads, changes and stores a command history document.
pub fn update_history(
    v: &mut vault::Vault,
    host_id: Option<core_model::HostId>,
    change: impl FnOnce(&mut term_intel::history::HistoryIndex),
) -> CmdResult<()> {
    let name = history_doc(host_id);
    let mut index: term_intel::history::HistoryIndex = v
        .get_device_settings(&name)?
        .and_then(|j| serde_json::from_value(j).ok())
        .unwrap_or_default();
    change(&mut index);
    if let Ok(value) = serde_json::to_value(&index) {
        v.put_settings(&name, &value, true)?;
    }
    Ok(())
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct LogIndex {
    pub logs: Vec<LogMetadata>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogInfo {
    pub id: String,
    pub host_id: Option<String>,
    pub host_label: String,
    pub started_at: f64,
    pub ended_at: Option<f64>,
    pub bytes: f64,
    pub bookmarked: bool,
    pub comment: Option<String>,
    pub device_name: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogEventDto {
    pub time: f64,
    pub kind: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogContent {
    pub cols: u16,
    pub rows: u16,
    pub duration: f64,
    pub complete: bool,
    pub events: Vec<LogEventDto>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub command: String,
    pub count: u32,
    /// Most recent use (unix seconds), or 0 when unknown (imported without a time).
    pub last_used: f64,
}

pub fn logs_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("logs")
}

/// [`load_index`], but an index that cannot be read is an error rather than empty.
pub fn load_index_strict(v: &vault::Vault) -> CmdResult<LogIndex> {
    match v.get_device_settings(LOG_INDEX)? {
        None => Ok(LogIndex::default()),
        Some(j) => serde_json::from_value(j)
            .map_err(|e| CmdError::internal(format!("the session log index is unreadable: {e}"))),
    }
}

pub fn load_index(v: &vault::Vault) -> CmdResult<LogIndex> {
    Ok(v.get_device_settings(LOG_INDEX)?
        .and_then(|j| serde_json::from_value(j).ok())
        .unwrap_or_default())
}

pub fn save_index(v: &mut vault::Vault, index: &LogIndex) -> CmdResult<()> {
    let value = serde_json::to_value(index).map_err(|e| CmdError::internal(e.to_string()))?;
    v.put_settings(LOG_INDEX, &value, true)?;
    Ok(())
}

fn info(m: &LogMetadata) -> LogInfo {
    LogInfo {
        id: m.id.0.to_string(),
        host_id: m.host_id.map(|h| h.to_string()),
        host_label: m.host_label.clone(),
        started_at: m.started_at as f64,
        ended_at: m.ended_at.map(|e| e as f64),
        bytes: m.bytes as f64,
        bookmarked: m.bookmarked,
        comment: m.comment.clone(),
        device_name: m.device_name.clone(),
    }
}

fn parse_id(id: &str) -> CmdResult<LogId> {
    uuid::Uuid::parse_str(id)
        .map(LogId)
        .map_err(|_| CmdError::invalid("invalid log id"))
}

/// Lists recorded session logs (newest first).
#[tauri::command]
#[specta::specta]
pub fn list_logs(state: State<'_, AppState>) -> CmdResult<Vec<LogInfo>> {
    state.with_vault(|v| {
        let mut logs: Vec<LogInfo> = load_index(v)?.logs.iter().map(info).collect();
        logs.sort_by(|a, b| b.started_at.total_cmp(&a.started_at));
        Ok(logs)
    })
}

/// Bookmarks (keeps) a log, optionally with a comment.
#[tauri::command]
#[specta::specta]
pub fn log_bookmark(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    bookmarked: bool,
    comment: Option<String>,
) -> CmdResult<()> {
    let lid = parse_id(&id)?;
    state.with_vault(|v| {
        let mut idx = load_index(v)?;
        let m = idx
            .logs
            .iter_mut()
            .find(|m| m.id == lid)
            .ok_or_else(|| CmdError::not_found("log not found"))?;
        m.bookmarked = bookmarked;
        if comment.is_some() || !bookmarked {
            m.comment = comment.filter(|c| !c.trim().is_empty());
        }
        save_index(v, &idx)
    })?;
    notify_changed(&app);
    Ok(())
}

/// Deletes a log that is not bookmarked.
#[tauri::command]
#[specta::specta]
pub fn log_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let lid = parse_id(&id)?;
    let dir = logs_dir(&state);
    state.with_vault(|v| {
        let mut idx = load_index(v)?;
        if idx.logs.iter().any(|m| m.id == lid && m.bookmarked) {
            return Err(CmdError::invalid(
                "remove the bookmark before deleting this log",
            ));
        }
        idx.logs.retain(|m| m.id != lid);
        let _ = std::fs::remove_file(dir.join(format!("{lid}.sshlog", lid = lid.0)));
        save_index(v, &idx)
    })?;
    notify_changed(&app);
    Ok(())
}

fn open_reader(
    state: &AppState,
    id: LogId,
) -> CmdResult<LogReader<std::io::BufReader<std::fs::File>>> {
    let key = state.with_vault(|v| Ok(v.derive_subkey(LOG_KEY_PURPOSE)?))?;
    let path = logs_dir(state).join(format!("{}.sshlog", id.0));
    let file =
        std::fs::File::open(&path).map_err(|_| CmdError::not_found("the log file is missing"))?;
    LogReader::open_recovering(std::io::BufReader::new(file), &key, id)
        .map_err(|e| CmdError::new(ErrorCode::Authentication, e.to_string()))
}

/// Runs `f` on a blocking thread: decrypting or exporting a whole log takes a while, and
/// the main thread (which draws the window) must not wait for it.
async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&AppState) -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<AppState>()))
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
}

/// Decrypts a log for replay in a read-only terminal tab.
#[tauri::command]
#[specta::specta]
pub async fn log_read(app: AppHandle, id: String) -> CmdResult<LogContent> {
    let lid = parse_id(&id)?;
    blocking(app, move |state| read_log(state, lid)).await
}

fn read_log(state: &AppState, lid: LogId) -> CmdResult<LogContent> {
    let reader = open_reader(state, lid)?;
    let header = reader.header().clone();
    let complete = reader.is_complete();
    let mut events = Vec::new();
    let mut duration: f64 = 0.0;
    for ev in reader {
        let ev = ev.map_err(|e| CmdError::new(ErrorCode::Authentication, e.to_string()))?;
        duration = duration.max(ev.time);
        if events.len() < 500_000 {
            events.push(LogEventDto {
                time: ev.time,
                kind: ev.kind.code().to_owned(),
                data: ev.data,
            });
        }
    }
    Ok(LogContent {
        cols: header.width,
        rows: header.height,
        duration,
        complete,
        events,
    })
}

/// Exports a decrypted `.cast` file to the user's downloads (or, without a downloads folder,
/// to `exports` in the app data directory; never a shared temporary directory). With
/// `redact`, secrets the core recognises (tokens, keys, passwords) are masked in it.
#[tauri::command]
#[specta::specta]
pub async fn log_export(app: AppHandle, id: String, redact: bool) -> CmdResult<String> {
    let lid = parse_id(&id)?;
    blocking(app, move |state| export_log(state, lid, redact)).await
}

fn export_log(state: &AppState, lid: LogId, redact: bool) -> CmdResult<String> {
    let reader = open_reader(state, lid)?;
    let downloads = dirs::download_dir()
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|h| PathBuf::from(h).join("Downloads"))
        })
        .filter(|p| p.is_dir());
    let dir = if let Some(d) = downloads {
        d
    } else {
        let d = state.data_dir.join("exports");
        create_private_dir(&d)?;
        d
    };
    let (path, file) = create_private_file(&dir, &format!("session-{}", lid.0), "cast")?;
    let out = std::io::BufWriter::new(file);
    if redact {
        reader.export_cast_mapped(out, term_intel::redact::redact)
    } else {
        reader.export_cast(out)
    }
    .map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(path.to_string_lossy().into_owned())
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(dir)
}

/// Creates `<stem>.<ext>` in `dir` (or `<stem>-2.<ext>`, … if taken) readable only by the
/// user. Never opens an existing file or follows a symlink planted under that name.
fn create_private_file(
    dir: &Path,
    stem: &str,
    ext: &str,
) -> std::io::Result<(PathBuf, std::fs::File)> {
    for n in 1..=100 {
        let name = if n == 1 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let path = dir.join(name);
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        match opts.open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "too many exports of this log already exist",
    ))
}

/// Recently used commands for a host (from shell integration), most frequent first. Commands
/// its open sessions ran are included (they are stored when the session ends).
#[tauri::command]
#[specta::specta]
pub fn history_list(
    state: State<'_, AppState>,
    completions: State<'_, crate::commands::complete::CompletionState>,
    host_id: Option<String>,
    limit: u32,
) -> CmdResult<Vec<HistoryItem>> {
    let recent = completions.recent(
        host_id
            .as_deref()
            .and_then(|h| uuid::Uuid::parse_str(h).ok())
            .map(core_model::HostId),
    );
    let name = host_id.map_or_else(|| HISTORY.to_owned(), |h| format!("{HISTORY}-{h}"));
    let name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(64)
        .collect();
    state.with_vault(|v| {
        let mut index: term_intel::history::HistoryIndex = v
            .get_device_settings(&name)?
            .and_then(|j| serde_json::from_value(j).ok())
            .unwrap_or_default();
        for (cmd, ts) in &recent {
            index.record(cmd, Some(*ts));
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64);
        Ok(index
            .prefix_matches("", now, limit as usize)
            .into_iter()
            .map(|(e, _)| HistoryItem {
                command: e.command.clone(),
                count: e.count,
                last_used: e.last_used as f64,
            })
            .collect())
    })
}

/// Removes a command from the history of a host (or of sessions without a saved host): it is
/// no longer listed or suggested.
#[tauri::command]
#[specta::specta]
pub fn history_remove(
    state: State<'_, AppState>,
    completions: State<'_, crate::commands::complete::CompletionState>,
    host_id: Option<String>,
    command: String,
) -> CmdResult<()> {
    let host = host_id
        .as_deref()
        .and_then(|h| uuid::Uuid::parse_str(h).ok())
        .map(core_model::HostId);
    if host_id.is_some() && host.is_none() {
        return Ok(());
    }
    state.with_vault(|v| {
        update_history(v, host, |index| {
            index.remove(&command);
        })
    })?;
    completions.forget(host, &command);
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn exports_are_new_private_files() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = create_private_file(dir.path(), "session-x", "cast").unwrap();
        let (b, _) = create_private_file(dir.path(), "session-x", "cast").unwrap();
        assert_eq!(a, dir.path().join("session-x.cast"));
        assert_eq!(b, dir.path().join("session-x-2.cast"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&a).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
            // A planted symlink is not followed.
            let target = dir.path().join("target");
            std::os::unix::fs::symlink(&target, dir.path().join("session-y.cast")).unwrap();
            let (c, _) = create_private_file(dir.path(), "session-y", "cast").unwrap();
            assert_eq!(c, dir.path().join("session-y-2.cast"));
            assert!(!target.exists());
            let sub = dir.path().join("exports");
            create_private_dir(&sub).unwrap();
            let mode = std::fs::metadata(&sub).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700);
        }
    }
}
