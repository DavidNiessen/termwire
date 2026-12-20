// SPDX-License-Identifier: GPL-3.0-or-later
//! Encrypted session logs (asciicast v2) and command history.

use crate::commands::blocking;
use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::state::AppState;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use session_log::{LogId, LogMetadata, LogReader, SessionKind};
use specta::Type;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager as _};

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

/// Session logs of this process: which are being recorded now, and for which vaults the logs
/// directory was already searched for logs missing from the index.
#[derive(Debug, Default)]
pub struct LogState {
    recording: Mutex<HashSet<LogId>>,
    scanned: Mutex<HashSet<uuid::Uuid>>,
}

impl LogState {
    /// Marks `id` as being recorded: it is listed as recording, kept out of retention and
    /// cannot be deleted until [`Self::stop`].
    pub fn start(&self, id: LogId) {
        self.recording.lock().insert(id);
    }

    /// Marks `id` as no longer being recorded.
    pub fn stop(&self, id: LogId) {
        self.recording.lock().remove(&id);
    }

    /// The logs being recorded now.
    pub fn recording(&self) -> HashSet<LogId> {
        self.recording.lock().clone()
    }

    /// Whether the logs directory still has to be searched for logs of vault `vault_id` that
    /// are missing from its index (once per vault and process). Marks it as searched.
    fn first_scan(&self, vault_id: uuid::Uuid) -> bool {
        self.scanned.lock().insert(vault_id)
    }
}

/// Name of this device, stored with the logs it records.
pub fn device_name() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| std::env::consts::OS.to_owned())
}

/// Path of the file of log `id` in `dir`.
pub fn log_path(dir: &Path, id: LogId) -> PathBuf {
    dir.join(format!("{}.sshlog", id.0))
}

fn millis(t: std::time::SystemTime) -> Option<i64> {
    t.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
}

/// Whether the log at `path` opens with `key` and its output showed no text, only escape
/// sequences and whitespace (see [`session_log::VisibleText`]). A log that cannot be read is
/// not taken for empty.
fn shows_nothing(path: &Path, key: &vault::SymmetricKey, id: LogId) -> bool {
    std::fs::File::open(path)
        .ok()
        .and_then(|f| LogReader::open_recovering(std::io::BufReader::new(f), key, id).ok())
        .is_some_and(|r| matches!(r.has_visible_output(), Ok(false)))
}

/// Repairs the index after sessions that did not end cleanly (the app quit or crashed, or
/// the vault locked before the end was saved), and adds logs that are missing from it.
///
/// * A log that is listed as recording although `recording` does not hold it ended when its
///   file was last written; one whose file is gone is removed from the index.
/// * With `key`, every log file in `dir` that is not in the index and opens with `key` (so it
///   belongs to this vault) is added, labelled with the title it was recorded under.
/// * With `key`, such logs whose session showed nothing (see [`shows_nothing`]) are deleted
///   instead, as a session that ends cleanly does with its log.
///
/// Returns whether the index changed.
pub fn reconcile_index(
    index: &mut LogIndex,
    dir: &Path,
    recording: &HashSet<LogId>,
    key: Option<&vault::SymmetricKey>,
    device: &str,
) -> bool {
    let mut changed = false;
    index.logs.retain_mut(|m| {
        if m.ended_at.is_some() || recording.contains(&m.id) {
            return true;
        }
        changed = true;
        let path = log_path(dir, m.id);
        let Ok(meta) = std::fs::metadata(&path) else {
            return false;
        };
        if key.is_some_and(|k| shows_nothing(&path, k, m.id)) {
            let _ = std::fs::remove_file(&path);
            return false;
        }
        m.bytes = meta.len();
        m.ended_at = Some(
            meta.modified()
                .ok()
                .and_then(millis)
                .map_or(m.started_at, |t| t.max(m.started_at)),
        );
        true
    });
    let Some(key) = key else { return changed };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return changed;
    };
    let known: HashSet<LogId> = index.logs.iter().map(|m| m.id).collect();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("sshlog") {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.parse::<LogId>().ok())
        else {
            continue;
        };
        if known.contains(&id) || recording.contains(&id) {
            continue;
        }
        let Ok(file) = std::fs::File::open(&path) else {
            continue;
        };
        // Logs of other vaults on this device do not open with this vault's key.
        let Ok(reader) = LogReader::open_recovering(std::io::BufReader::new(file), key, id) else {
            continue;
        };
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let header = reader.header().clone();
        if matches!(reader.has_visible_output(), Ok(false)) {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        let modified = meta.modified().ok().and_then(millis);
        let started_at = header
            .timestamp
            .and_then(|s| s.checked_mul(1000))
            .or(modified)
            .unwrap_or(0);
        index.logs.push(LogMetadata {
            id,
            host_id: None,
            kind: None,
            host_label: header
                .title
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| "Unknown session".to_owned()),
            started_at,
            ended_at: Some(modified.map_or(started_at, |t| t.max(started_at))),
            bytes: meta.len(),
            bookmarked: false,
            comment: None,
            device_name: device.to_owned(),
        });
        changed = true;
    }
    changed
}

/// Deletes the logs `policy` does not keep, from `index` and from `dir`. Logs being recorded
/// (`recording`) are neither deleted nor counted. Returns how many were deleted.
pub fn apply_retention(
    index: &mut LogIndex,
    dir: &Path,
    recording: &HashSet<LogId>,
    policy: &session_log::RetentionPolicy,
) -> usize {
    let done: Vec<LogMetadata> = index
        .logs
        .iter()
        .filter(|m| !recording.contains(&m.id))
        .cloned()
        .collect();
    let delete: HashSet<LogId> = session_log::select_for_deletion(&done, policy)
        .into_iter()
        .collect();
    for id in &delete {
        let _ = std::fs::remove_file(log_path(dir, *id));
    }
    index.logs.retain(|m| !delete.contains(&m.id));
    delete.len()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LogIndex {
    pub logs: Vec<LogMetadata>,
}

/// What kind of session a log recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LogKind {
    Ssh,
    Telnet,
    Serial,
    Local,
    Mosh,
    Container,
}

impl From<SessionKind> for LogKind {
    fn from(k: SessionKind) -> Self {
        match k {
            SessionKind::Ssh => Self::Ssh,
            SessionKind::Telnet => Self::Telnet,
            SessionKind::Serial => Self::Serial,
            SessionKind::Local => Self::Local,
            SessionKind::Mosh => Self::Mosh,
            SessionKind::Container => Self::Container,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogInfo {
    pub id: String,
    /// `None` for logs recorded before the kind was stored.
    pub kind: Option<LogKind>,
    pub host_id: Option<String>,
    pub host_label: String,
    pub started_at: f64,
    pub ended_at: Option<f64>,
    pub bytes: f64,
    pub bookmarked: bool,
    pub comment: Option<String>,
    pub device_name: String,
    /// The session is still running: the log grows and has no end yet.
    pub recording: bool,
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
    /// The log ends with its end record: the session ended and everything was saved.
    pub complete: bool,
    /// The session is still running: what was recorded until now.
    pub recording: bool,
}

/// What [`log_read`] sends: the events in order, a few at a time, then the summary.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum LogReadEvent {
    Events { events: Vec<LogEventDto> },
    End { content: LogContent },
}

/// Events sent to the log viewer at most (a longer log shows its start).
const MAX_READ_EVENTS: usize = 500_000;
/// Bytes of event data per [`LogReadEvent::Events`] message: one message of a whole long
/// log would hold up both ends of the IPC while it is encoded and parsed.
const READ_CHUNK_BYTES: usize = 1 << 20;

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

fn info(m: &LogMetadata, recording: &HashSet<LogId>) -> LogInfo {
    LogInfo {
        id: m.id.0.to_string(),
        kind: m.kind.map(LogKind::from),
        host_id: m.host_id.map(|h| h.to_string()),
        host_label: m.host_label.clone(),
        started_at: m.started_at as f64,
        ended_at: m.ended_at.map(|e| e as f64),
        bytes: m.bytes as f64,
        bookmarked: m.bookmarked,
        comment: m.comment.clone(),
        device_name: m.device_name.clone(),
        recording: recording.contains(&m.id),
    }
}

fn parse_id(id: &str) -> CmdResult<LogId> {
    uuid::Uuid::parse_str(id)
        .map(LogId)
        .map_err(|_| CmdError::invalid("invalid log id"))
}

/// Lists recorded session logs (newest first). Logs of sessions that did not end cleanly
/// get their end, and logs missing from the index are added first.
#[tauri::command]
#[specta::specta]
pub async fn list_logs(app: AppHandle) -> CmdResult<Vec<LogInfo>> {
    blocking(app.clone(), move |state| {
        let logs = app.state::<LogState>();
        let dir = logs_dir(state);
        let (before, key) = state.with_vault(|v| {
            let key = if logs.first_scan(v.vault_id()) {
                Some(v.derive_subkey(LOG_KEY_PURPOSE)?)
            } else {
                None
            };
            Ok((load_index(v)?, key))
        })?;
        // The files are read (and decrypted) without the vault lock, which every other
        // command waits for; what changed is merged into the index as it is then.
        let mut after = before.clone();
        let changed = reconcile_index(
            &mut after,
            &dir,
            &logs.recording(),
            key.as_ref(),
            &device_name(),
        );
        state.with_vault(|v| {
            // Taken with the vault held: a recording that starts now is not in the index yet.
            let recording = logs.recording();
            let mut idx = load_index(v)?;
            if changed && merge_reconciled(&mut idx, &before, &after, &recording) {
                save_index(v, &idx)?;
            }
            let mut list: Vec<LogInfo> = idx.logs.iter().map(|m| info(m, &recording)).collect();
            list.sort_by(|a, b| b.started_at.total_cmp(&a.started_at));
            Ok(list)
        })
    })
    .await
}

/// Applies what [`reconcile_index`] changed from `before` to `after` to `index`, the index
/// as it is now (sessions may have started, ended or been deleted meanwhile). Logs being
/// recorded now are left alone. Returns whether `index` changed.
fn merge_reconciled(
    index: &mut LogIndex,
    before: &LogIndex,
    after: &LogIndex,
    recording: &HashSet<LogId>,
) -> bool {
    let mut changed = false;
    let reconciled: std::collections::HashMap<LogId, &LogMetadata> =
        after.logs.iter().map(|m| (m.id, m)).collect();
    let listed: HashSet<LogId> = before.logs.iter().map(|m| m.id).collect();
    index.logs.retain_mut(|m| {
        // Only logs still left unended as they were found are repaired.
        if m.ended_at.is_some() || recording.contains(&m.id) || !listed.contains(&m.id) {
            return true;
        }
        match reconciled.get(&m.id) {
            None => {
                changed = true;
                false
            }
            Some(r) if r.ended_at.is_some() => {
                m.ended_at = r.ended_at;
                m.bytes = r.bytes;
                changed = true;
                true
            }
            Some(_) => true,
        }
    });
    let known: HashSet<LogId> = index.logs.iter().map(|m| m.id).collect();
    for m in &after.logs {
        if !listed.contains(&m.id) && !known.contains(&m.id) && !recording.contains(&m.id) {
            index.logs.push(m.clone());
            changed = true;
        }
    }
    changed
}

/// Bookmarks (keeps) a log, optionally with a comment.
#[tauri::command]
#[specta::specta]
pub async fn log_bookmark(
    app: AppHandle,
    id: String,
    bookmarked: bool,
    comment: Option<String>,
) -> CmdResult<()> {
    let lid = parse_id(&id)?;
    blocking(app.clone(), move |state| {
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
        })
    })
    .await?;
    notify_changed(&app);
    Ok(())
}

/// Deletes a log that is not bookmarked.
#[tauri::command]
#[specta::specta]
pub async fn log_delete(app: AppHandle, id: String) -> CmdResult<()> {
    let lid = parse_id(&id)?;
    if app.state::<LogState>().recording().contains(&lid) {
        return Err(CmdError::invalid(
            "this session is still being recorded: close it before deleting its log",
        ));
    }
    blocking(app.clone(), move |state| {
        let dir = logs_dir(state);
        state.with_vault(|v| {
            let mut idx = load_index(v)?;
            if idx.logs.iter().any(|m| m.id == lid && m.bookmarked) {
                return Err(CmdError::invalid(
                    "remove the bookmark before deleting this log",
                ));
            }
            idx.logs.retain(|m| m.id != lid);
            save_index(v, &idx)
        })?;
        // Out of the index first: the file is removed without the vault lock.
        let _ = std::fs::remove_file(log_path(&dir, lid));
        Ok(())
    })
    .await?;
    notify_changed(&app);
    Ok(())
}

/// Deletes every log that is not bookmarked and not being recorded. Returns how many were
/// deleted.
#[tauri::command]
#[specta::specta]
pub async fn log_delete_all(app: AppHandle) -> CmdResult<u32> {
    let handle = app.clone();
    let deleted = blocking(app.clone(), move |state| {
        let dir = logs_dir(state);
        state.with_vault(|v| {
            // Taken with the vault held: a recording that starts now is not in the index yet.
            let recording = handle.state::<LogState>().recording();
            let mut idx = load_index(v)?;
            let deleted = delete_unkept(&mut idx, &dir, &recording);
            if deleted > 0 {
                save_index(v, &idx)?;
            }
            Ok(deleted)
        })
    })
    .await?;
    if deleted > 0 {
        notify_changed(&app);
    }
    Ok(u32::try_from(deleted).unwrap_or(u32::MAX))
}

/// Deletes the logs of `index` that are neither bookmarked nor being recorded, with their
/// files. Returns how many.
fn delete_unkept(index: &mut LogIndex, dir: &Path, recording: &HashSet<LogId>) -> usize {
    let before = index.logs.len();
    index.logs.retain(|m| {
        let keep = m.bookmarked || recording.contains(&m.id);
        if !keep {
            let _ = std::fs::remove_file(log_path(dir, m.id));
        }
        keep
    });
    before - index.logs.len()
}

fn open_reader(
    state: &AppState,
    id: LogId,
) -> CmdResult<LogReader<std::io::BufReader<std::fs::File>>> {
    let key = state.with_vault(|v| Ok(v.derive_subkey(LOG_KEY_PURPOSE)?))?;
    let path = log_path(&logs_dir(state), id);
    let file =
        std::fs::File::open(&path).map_err(|_| CmdError::not_found("the log file is missing"))?;
    LogReader::open_recovering(std::io::BufReader::new(file), &key, id)
        .map_err(|e| CmdError::new(ErrorCode::Authentication, e.to_string()))
}

/// Decrypts a log for a read-only terminal tab: its events go to `events` in chunks, ending
/// with [`LogReadEvent::End`].
#[tauri::command]
#[specta::specta]
pub async fn log_read(app: AppHandle, id: String, events: Channel<LogReadEvent>) -> CmdResult<()> {
    let lid = parse_id(&id)?;
    let recording = app.state::<LogState>().recording().contains(&lid);
    blocking(app, move |state| {
        read_log(state, lid, recording, |e| {
            events
                .send(e)
                .map_err(|e| CmdError::internal(e.to_string()))
        })
    })
    .await
}

fn read_log(
    state: &AppState,
    lid: LogId,
    recording: bool,
    mut send: impl FnMut(LogReadEvent) -> CmdResult<()>,
) -> CmdResult<()> {
    let reader = open_reader(state, lid)?;
    let header = reader.header().clone();
    let complete = reader.is_complete();
    let mut chunk = Vec::new();
    let mut chunk_bytes = 0;
    let mut sent = 0;
    let mut duration: f64 = 0.0;
    for ev in reader {
        let ev = ev.map_err(|e| CmdError::new(ErrorCode::Authentication, e.to_string()))?;
        duration = duration.max(ev.time);
        if sent + chunk.len() >= MAX_READ_EVENTS {
            continue;
        }
        chunk_bytes += ev.data.len();
        chunk.push(LogEventDto {
            time: ev.time,
            kind: ev.kind.code().to_owned(),
            data: ev.data,
        });
        if chunk_bytes >= READ_CHUNK_BYTES {
            sent += chunk.len();
            chunk_bytes = 0;
            send(LogReadEvent::Events {
                events: std::mem::take(&mut chunk),
            })?;
        }
    }
    if !chunk.is_empty() {
        send(LogReadEvent::Events { events: chunk })?;
    }
    send(LogReadEvent::End {
        content: LogContent {
            cols: header.width,
            rows: header.height,
            duration,
            complete,
            recording,
        },
    })
}

/// Most matching lines returned per log by [`logs_search`].
const MATCHES_PER_LOG: usize = 20;

/// A line of a log's output that matches a search.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogMatch {
    /// Seconds since the start of the recording.
    pub time: f64,
    /// The line, without escape sequences, shortened around the match.
    pub line: String,
}

/// The matches of a search in one log.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogSearchHit {
    pub id: String,
    /// The first matching lines (at most 20).
    pub matches: Vec<LogMatch>,
    /// How many lines match (at most 1000 are counted).
    pub total: u32,
}

/// Searches the output of the logs `ids` for `query` (case-insensitive, escape sequences
/// ignored). Returns the logs with matches, in the order of `ids`. Logs that cannot be read
/// are left out.
#[tauri::command]
#[specta::specta]
pub async fn logs_search(
    app: AppHandle,
    query: String,
    ids: Vec<String>,
) -> CmdResult<Vec<LogSearchHit>> {
    let ids: Vec<LogId> = ids.iter().filter_map(|id| id.parse().ok()).collect();
    if query.trim().is_empty() || ids.is_empty() {
        return Ok(Vec::new());
    }
    blocking(app, move |state| {
        let key = state.with_vault(|v| Ok(v.derive_subkey(LOG_KEY_PURPOSE)?))?;
        Ok(search_logs(&logs_dir(state), &key, &ids, &query))
    })
    .await
}

fn search_logs(
    dir: &Path,
    key: &vault::SymmetricKey,
    ids: &[LogId],
    query: &str,
) -> Vec<LogSearchHit> {
    let search = |id: LogId| -> Option<LogSearchHit> {
        let file = std::fs::File::open(log_path(dir, id)).ok()?;
        let reader = LogReader::open_recovering(std::io::BufReader::new(file), key, id).ok()?;
        let found = reader.search(query).ok()?;
        (!found.is_empty()).then(|| LogSearchHit {
            id: id.0.to_string(),
            total: u32::try_from(found.len()).unwrap_or(u32::MAX),
            matches: found
                .into_iter()
                .take(MATCHES_PER_LOG)
                .map(|m| LogMatch {
                    time: m.time,
                    line: m.line_excerpt,
                })
                .collect(),
        })
    };
    // Each log is decrypted and searched on its own: a few at once.
    let workers = std::thread::available_parallelism()
        .map_or(1, std::num::NonZero::get)
        .clamp(1, SEARCH_THREADS)
        .min(ids.len());
    if workers <= 1 {
        return ids.iter().filter_map(|&id| search(id)).collect();
    }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let mut found: Vec<(usize, LogSearchHit)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                scope.spawn(|| {
                    let mut out = Vec::new();
                    loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(&id) = ids.get(i) else { break out };
                        if let Some(hit) = search(id) {
                            out.push((i, hit));
                        }
                    }
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    });
    // In the order of `ids`.
    found.sort_unstable_by_key(|(i, _)| *i);
    found.into_iter().map(|(_, hit)| hit).collect()
}

/// Logs searched at once by [`logs_search`].
const SEARCH_THREADS: usize = 4;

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
pub async fn history_list(
    app: AppHandle,
    host_id: Option<String>,
    limit: u32,
) -> CmdResult<Vec<HistoryItem>> {
    let completions = app.state::<crate::commands::complete::CompletionState>();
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
    blocking(app.clone(), move |state| {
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
    })
    .await
}

/// Removes a command from the history of a host (or of sessions without a saved host): it is
/// no longer listed or suggested.
#[tauri::command]
#[specta::specta]
pub async fn history_remove(
    app: AppHandle,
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
    let removed = command.clone();
    blocking(app.clone(), move |state| {
        state.with_vault(|v| {
            update_history(v, host, |index| {
                index.remove(&removed);
            })
        })
    })
    .await?;
    app.state::<crate::commands::complete::CompletionState>()
        .forget(host, &command);
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn write_log(dir: &Path, key: &vault::SymmetricKey, title: &str, finish: bool) -> LogId {
        write_log_of(dir, key, title, b"hello\r\n", finish)
    }

    fn write_log_of(
        dir: &Path,
        key: &vault::SymmetricKey,
        title: &str,
        output: &[u8],
        finish: bool,
    ) -> LogId {
        let id = LogId::new();
        let file = std::fs::File::create(log_path(dir, id)).unwrap();
        let mut header = session_log::CastHeader::new(80, 24, Some(1_700_000_000));
        header.title = Some(title.to_owned());
        let mut w = session_log::LogWriter::create(
            file,
            key,
            id,
            &header,
            session_log::WriterOptions::default(),
        )
        .unwrap();
        w.output(output).unwrap();
        w.flush().unwrap();
        if finish {
            w.finish().unwrap();
        }
        id
    }

    fn meta(id: LogId, ended_at: Option<i64>) -> LogMetadata {
        LogMetadata {
            id,
            host_id: None,
            kind: Some(SessionKind::Local),
            host_label: "pwsh".into(),
            started_at: 1_000,
            ended_at,
            bytes: 0,
            bookmarked: false,
            comment: None,
            device_name: "laptop".into(),
        }
    }

    #[test]
    fn logs_left_recording_by_an_earlier_run_are_ended() {
        let dir = tempfile::tempdir().unwrap();
        let key = vault::SymmetricKey::generate().unwrap();
        let interrupted = write_log(dir.path(), &key, "pwsh", false);
        let live = write_log(dir.path(), &key, "pwsh", false);
        let gone = LogId::new();
        let done = write_log(dir.path(), &key, "pwsh", true);
        let mut idx = LogIndex {
            logs: vec![
                meta(interrupted, None),
                meta(live, None),
                meta(gone, None),
                meta(done, Some(2_000)),
            ],
        };
        let recording = HashSet::from([live]);
        assert!(reconcile_index(
            &mut idx,
            dir.path(),
            &recording,
            None,
            "laptop"
        ));
        let ids: Vec<LogId> = idx.logs.iter().map(|m| m.id).collect();
        // A log whose file is gone is dropped; the others stay.
        assert_eq!(ids, [interrupted, live, done]);
        let size = std::fs::metadata(log_path(dir.path(), interrupted))
            .unwrap()
            .len();
        assert!(idx.logs[0].ended_at.unwrap() >= 1_000);
        assert_eq!(idx.logs[0].bytes, size);
        // A log being recorded and a finished one are left as they are.
        assert_eq!(idx.logs[1].ended_at, None);
        assert_eq!(idx.logs[2].ended_at, Some(2_000));
        assert!(!reconcile_index(
            &mut idx,
            dir.path(),
            &recording,
            None,
            "laptop"
        ));
    }

    #[test]
    fn logs_left_behind_that_showed_nothing_are_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let key = vault::SymmetricKey::generate().unwrap();
        // ConPTY setting up a terminal whose shell was closed before it printed anything.
        let nothing = b"\x1b[?9001h\x1b[?1004h\x1b[2J\x1b[H\x1b]0;powershell\x07\r\n";
        let listed = write_log_of(dir.path(), &key, "pwsh", nothing, false);
        let orphan = write_log_of(dir.path(), &key, "pwsh", nothing, true);
        let shown = write_log(dir.path(), &key, "pwsh", false);
        let live = write_log_of(dir.path(), &key, "pwsh", nothing, false);
        let mut idx = LogIndex {
            logs: vec![meta(listed, None), meta(shown, None), meta(live, None)],
        };
        let recording = HashSet::from([live]);
        // Without the key they cannot be read, so they are kept.
        let mut without_key = idx.clone();
        reconcile_index(&mut without_key, dir.path(), &recording, None, "laptop");
        assert_eq!(without_key.logs.len(), 3);
        assert!(log_path(dir.path(), listed).exists());

        assert!(reconcile_index(
            &mut idx,
            dir.path(),
            &recording,
            Some(&key),
            "laptop"
        ));
        let ids: Vec<LogId> = idx.logs.iter().map(|m| m.id).collect();
        assert_eq!(ids, [shown, live]);
        assert!(!log_path(dir.path(), listed).exists());
        assert!(!log_path(dir.path(), orphan).exists());
        // A session being recorded may still show something.
        assert!(log_path(dir.path(), live).exists());
    }

    #[test]
    fn log_files_missing_from_the_index_are_added_if_they_belong_to_the_vault() {
        let dir = tempfile::tempdir().unwrap();
        let key = vault::SymmetricKey::generate().unwrap();
        let other = vault::SymmetricKey::generate().unwrap();
        let known = write_log(dir.path(), &key, "zsh", true);
        let lost = write_log(dir.path(), &key, "Windows PowerShell", false);
        let live = write_log(dir.path(), &key, "pwsh", false);
        let foreign = write_log(dir.path(), &other, "other vault", true);
        std::fs::write(dir.path().join("notes.txt"), "x").unwrap();
        std::fs::write(dir.path().join("not-a-uuid.sshlog"), "x").unwrap();
        let mut idx = LogIndex {
            logs: vec![meta(known, Some(2_000))],
        };
        let recording = HashSet::from([live]);
        // Without the key nothing is searched for.
        assert!(!reconcile_index(
            &mut idx,
            dir.path(),
            &recording,
            None,
            "laptop"
        ));
        assert!(reconcile_index(
            &mut idx,
            dir.path(),
            &recording,
            Some(&key),
            "laptop"
        ));
        assert_eq!(idx.logs.len(), 2);
        let added = &idx.logs[1];
        assert_eq!(added.id, lost);
        assert_eq!(added.host_label, "Windows PowerShell");
        assert_eq!(added.started_at, 1_700_000_000_000);
        assert!(added.ended_at.is_some());
        assert_eq!(added.device_name, "laptop");
        assert!(added.bytes > 0);
        assert!(!idx.logs.iter().any(|m| m.id == foreign || m.id == live));
        assert!(!reconcile_index(
            &mut idx,
            dir.path(),
            &recording,
            Some(&key),
            "laptop"
        ));
    }

    #[test]
    fn repairs_found_without_the_vault_lock_merge_into_the_index_as_it_is_then() {
        let (interrupted, gone, recorded, found, started) = (
            LogId::new(),
            LogId::new(),
            LogId::new(),
            LogId::new(),
            LogId::new(),
        );
        let before = LogIndex {
            logs: vec![
                meta(interrupted, None),
                meta(gone, None),
                meta(recorded, None),
            ],
        };
        // What `reconcile_index` made of it: one ended, one dropped, one file added.
        let mut ended = meta(interrupted, Some(5_000));
        ended.bytes = 42;
        let after = LogIndex {
            logs: vec![ended, meta(recorded, Some(6_000)), meta(found, Some(7_000))],
        };
        // Meanwhile: `recorded` started recording again (a resumed session), a new session
        // started, and `gone` was ended by its session after all.
        let mut now = LogIndex {
            logs: vec![
                meta(interrupted, None),
                meta(gone, Some(3_000)),
                meta(recorded, None),
                meta(started, None),
            ],
        };
        let recording = HashSet::from([recorded, started]);
        assert!(merge_reconciled(&mut now, &before, &after, &recording));
        let by_id = |id: LogId| now.logs.iter().find(|m| m.id == id).cloned();
        assert_eq!(by_id(interrupted).unwrap().ended_at, Some(5_000));
        assert_eq!(by_id(interrupted).unwrap().bytes, 42);
        assert_eq!(by_id(gone).unwrap().ended_at, Some(3_000));
        assert_eq!(by_id(recorded).unwrap().ended_at, None);
        assert_eq!(by_id(started).unwrap().ended_at, None);
        assert_eq!(by_id(found).unwrap().ended_at, Some(7_000));
        assert_eq!(now.logs.len(), 5);
        // Merging again changes nothing.
        assert!(!merge_reconciled(&mut now, &before, &after, &recording));

        // A log dropped by the repair is dropped from the index too, unless it ended.
        let mut now = before.clone();
        let after = LogIndex { logs: Vec::new() };
        assert!(merge_reconciled(&mut now, &before, &after, &HashSet::new()));
        assert!(now.logs.is_empty());
    }

    #[test]
    fn retention_deletes_files_but_not_logs_being_recorded() {
        let dir = tempfile::tempdir().unwrap();
        let key = vault::SymmetricKey::generate().unwrap();
        let ids: Vec<LogId> = (0..4)
            .map(|_| write_log(dir.path(), &key, "pwsh", true))
            .collect();
        let mut idx = LogIndex {
            logs: ids
                .iter()
                .zip(1..)
                .map(|(id, n)| LogMetadata {
                    started_at: n * 1_000,
                    ..meta(*id, Some(n * 1_000 + 500))
                })
                .collect(),
        };
        // The oldest is still being recorded (a long session): it stays and does not count.
        let recording = HashSet::from([ids[0]]);
        let policy = session_log::RetentionPolicy {
            keep_last: Some(2),
            max_total_bytes: None,
        };
        assert_eq!(
            apply_retention(&mut idx, dir.path(), &recording, &policy),
            1
        );
        let left: Vec<LogId> = idx.logs.iter().map(|m| m.id).collect();
        assert_eq!(left, [ids[0], ids[2], ids[3]]);
        assert!(!log_path(dir.path(), ids[1]).exists());
        assert!(log_path(dir.path(), ids[0]).exists());
    }

    #[test]
    fn deleting_all_logs_keeps_bookmarks_and_recordings() {
        let dir = tempfile::tempdir().unwrap();
        let key = vault::SymmetricKey::generate().unwrap();
        let ids: Vec<LogId> = (0..4)
            .map(|_| write_log(dir.path(), &key, "pwsh", true))
            .collect();
        let mut idx = LogIndex {
            logs: ids.iter().map(|id| meta(*id, Some(2_000))).collect(),
        };
        idx.logs[1].bookmarked = true;
        idx.logs[2].ended_at = None;
        let recording = HashSet::from([ids[2]]);
        assert_eq!(delete_unkept(&mut idx, dir.path(), &recording), 2);
        let left: Vec<LogId> = idx.logs.iter().map(|m| m.id).collect();
        assert_eq!(left, [ids[1], ids[2]]);
        assert!(!log_path(dir.path(), ids[0]).exists());
        assert!(!log_path(dir.path(), ids[3]).exists());
        assert!(log_path(dir.path(), ids[1]).exists());
        assert_eq!(delete_unkept(&mut idx, dir.path(), &recording), 0);
    }

    #[test]
    fn searches_the_output_of_the_logs_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let key = vault::SymmetricKey::generate().unwrap();
        let a = write_log(dir.path(), &key, "pwsh", true);
        let b = write_log(dir.path(), &key, "pwsh", false);
        let c = LogId::new();
        let hits = search_logs(dir.path(), &key, &[c, b, a], "HELLO");
        let ids: Vec<&str> = hits.iter().map(|h| h.id.as_str()).collect();
        // A missing log is left out; a log still being written is searched up to its end.
        assert_eq!(ids, [b.0.to_string(), a.0.to_string()]);
        assert_eq!(hits[0].total, 1);
        assert_eq!(hits[0].matches[0].line, "hello");
        assert!(search_logs(dir.path(), &key, &[a], "nowhere").is_empty());
        let other = vault::SymmetricKey::generate().unwrap();
        assert!(search_logs(dir.path(), &other, &[a], "hello").is_empty());
    }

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
