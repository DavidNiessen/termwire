// SPDX-License-Identifier: GPL-3.0-or-later
//! Per-session side channels: encrypted session logs, shell-integration tracking and command
//! history. Failures here never interrupt the terminal session.
//!
//! A log is added to the index (without an end) once its session shows something, so it is
//! listed, can be opened while it is recorded and is found again if the app quits or crashes
//! before the session ends (see [`crate::commands::logs::reconcile_index`]). Buffered output
//! is sealed into the file every few seconds even while the session is idle, and the end is
//! saved when the session ends. A session that showed nothing (only escape sequences and
//! whitespace, see [`session_log::VisibleText`]) is never listed, and its file is deleted when
//! it ends.
//!
//! All of it happens on a thread of the recording's own (see [`Recorder`]): sealing a chunk
//! (compressing, encrypting, writing) never holds up the session's output.

use crate::commands::complete::CompletionState;
use crate::commands::logs::{
    LOG_KEY_PURPOSE, LogState, apply_retention, device_name, load_index, log_path, logs_dir,
    notify_changed, save_index, update_history,
};
use crate::prefs::LoggingPrefs;
use crate::state::AppState;
use core_model::HostId;
use session_log::{
    CastHeader, LogError, LogId, LogMetadata, LogWriter, SessionKind, WriterOptions,
};
use std::fs::File;
use std::io::BufWriter;
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use term_intel::shell::{ShellEvent, ShellIntegrationParser};

/// How often buffered output of an idle session is checked for sealing (output older than
/// [`WriterOptions::flush_interval`] is sealed).
const FLUSH_TICK: Duration = Duration::from_secs(1);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// Output chunks (and resizes) a recording's thread may be behind by before the session
/// waits for it.
const QUEUE: usize = 256;

/// What the recording's thread is asked to do.
enum Msg {
    Output(Vec<u8>),
    Resize(u16, u16),
    /// End the recording, then say so.
    Finish(std::sync::mpsc::Sender<()>),
}

/// Records one session on a thread of its own. Clones share the recording; it ends with
/// [`Self::finish`], or when the last clone is dropped.
#[derive(Clone)]
pub struct Recorder {
    tx: SyncSender<Msg>,
}

struct Inner {
    app: AppHandle,
    kind: SessionKind,
    host_id: Option<HostId>,
    host_label: String,
    writer: Option<LogWriter<BufWriter<File>>>,
    id: LogId,
    started_at: i64,
    parser: ShellIntegrationParser,
    history: Vec<String>,
    /// Added to the index (at the first visible output).
    listed: bool,
    finished: bool,
    /// Writing the log failed (said once in the app's log; the writer records nothing more).
    write_failed: bool,
}

impl Recorder {
    /// Starts recording if session logging is enabled (Settings → Security → Session logs).
    /// Only command lines that carry the session's `nonce` go to the history.
    pub fn start(
        app: &AppHandle,
        kind: SessionKind,
        host_id: Option<HostId>,
        host_label: &str,
        cols: u16,
        rows: u16,
        nonce: &str,
    ) -> Self {
        let id = LogId::new();
        let started_at = now_ms();
        let writer = open_writer(app, id, host_label, cols, rows, started_at);
        let inner = Inner {
            app: app.clone(),
            kind,
            host_id,
            host_label: host_label.to_owned(),
            writer,
            id,
            started_at,
            parser: ShellIntegrationParser::with_nonce(nonce),
            history: Vec::new(),
            listed: false,
            finished: false,
            write_failed: false,
        };
        let (tx, rx) = sync_channel(QUEUE);
        let spawned = std::thread::Builder::new()
            .name("session-recorder".into())
            .spawn(move || record(inner, &rx));
        if let Err(e) = spawned {
            tracing::warn!(error = %e, "could not start recording a session");
        }
        Self { tx }
    }

    /// Feeds terminal output.
    pub fn output(&self, data: &[u8]) {
        let _ = self.tx.send(Msg::Output(data.to_vec()));
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        let _ = self.tx.send(Msg::Resize(cols, rows));
    }

    /// Finalizes the log, applies retention and stores command history, once what was fed
    /// before is recorded. Later calls (from clones) do nothing.
    pub fn finish(&self) {
        let (done, finished) = std::sync::mpsc::channel();
        if self.tx.send(Msg::Finish(done)).is_ok() {
            let _ = finished.recv();
        }
    }
}

/// The recording's thread: records what arrives on `rx` and seals buffered output every
/// [`FLUSH_TICK`], so output of an idle session reaches the file (and survives the app
/// quitting) without waiting for more output. Ends with the recording.
fn record(mut inner: Inner, rx: &Receiver<Msg>) {
    let mut next_tick = std::time::Instant::now() + FLUSH_TICK;
    loop {
        let msg = if inner.writer.is_some() {
            match rx.recv_timeout(next_tick.saturating_duration_since(std::time::Instant::now())) {
                Ok(msg) => Some(msg),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        } else {
            match rx.recv() {
                Ok(msg) => Some(msg),
                Err(_) => break,
            }
        };
        match msg {
            Some(Msg::Output(data)) => inner.output(&data),
            Some(Msg::Resize(cols, rows)) => {
                if let Some(w) = inner.writer.as_mut() {
                    let wrote = w.resize(cols, rows);
                    inner.wrote(wrote);
                }
            }
            Some(Msg::Finish(done)) => {
                inner.finish();
                let _ = done.send(());
                return;
            }
            None => {}
        }
        if std::time::Instant::now() >= next_tick {
            next_tick = std::time::Instant::now() + FLUSH_TICK;
            if let Some(w) = inner.writer.as_mut() {
                let wrote = w.poll_flush();
                inner.wrote(wrote);
            }
        }
    }
    // Every clone is gone: `Inner`'s drop saves the log.
}

/// Creates the log file and its writer, or `None` if logging is off or impossible. The log
/// counts as recording (see [`LogState`]) before its file exists, so the index repair never
/// takes it for a log left behind by an earlier run.
fn open_writer(
    app: &AppHandle,
    id: LogId,
    host_label: &str,
    cols: u16,
    rows: u16,
    started_at: i64,
) -> Option<LogWriter<BufWriter<File>>> {
    let state = app.state::<AppState>();
    let prefs: LoggingPrefs = crate::prefs::load(app, crate::prefs::LOGGING);
    if !prefs.enabled {
        return None;
    }
    let key = state
        .with_vault(|v| Ok(v.derive_subkey(LOG_KEY_PURPOSE)?))
        .ok()?;
    let dir = logs_dir(&state);
    std::fs::create_dir_all(&dir).ok()?;
    let logs = app.state::<LogState>();
    logs.start(id);
    let writer = (|| {
        let file = File::create(log_path(&dir, id)).ok()?;
        let mut header = CastHeader::new(cols, rows, Some(started_at / 1000));
        header.title = Some(host_label.to_owned());
        LogWriter::create(
            BufWriter::new(file),
            &key,
            id,
            &header,
            WriterOptions::default(),
        )
        .ok()
    })();
    if writer.is_none() {
        logs.stop(id);
        let _ = std::fs::remove_file(log_path(&dir, id));
    }
    writer
}

impl Inner {
    /// Takes note of how writing to the log went. After a failure (a full disk, say) the
    /// writer records nothing more, and the log keeps what it had written completely: the
    /// first failure is logged, later ones are the same.
    fn wrote(&mut self, result: Result<(), LogError>) {
        if let Err(e) = result
            && !std::mem::replace(&mut self.write_failed, true)
        {
            tracing::warn!(error = %e, "could not write a session log: it stops recording");
        }
    }

    fn metadata(&self, ended_at: Option<i64>, bytes: u64) -> LogMetadata {
        LogMetadata {
            id: self.id,
            host_id: self.host_id,
            kind: Some(self.kind),
            host_label: self.host_label.clone(),
            started_at: self.started_at,
            ended_at,
            bytes,
            bookmarked: false,
            comment: None,
            device_name: device_name(),
        }
    }

    /// Lists the log as recording. The index is a vault document: it is saved on a blocking
    /// thread of its own, so the recording does not wait for the vault.
    fn index_start(&mut self) {
        self.listed = true;
        let app = self.app.clone();
        let metadata = self.metadata(None, 0);
        drop(tauri::async_runtime::spawn_blocking(move || {
            list_recording(&app, metadata);
        }));
    }

    fn output(&mut self, data: &[u8]) {
        if self.finished {
            return;
        }
        if let Some(w) = self.writer.as_mut() {
            let wrote = w.output(data).and_then(|()| w.poll_flush());
            self.wrote(wrote);
        }
        if !self.listed
            && self
                .writer
                .as_ref()
                .is_some_and(LogWriter::has_visible_output)
        {
            self.index_start();
        }
        for ev in self.parser.feed(data) {
            match ev {
                ShellEvent::CommandExecuted { command: Some(cmd) } => {
                    if !cmd.trim().is_empty() && self.history.len() < 10_000 {
                        self.app
                            .state::<CompletionState>()
                            .record(self.host_id, &cmd);
                        self.history.push(cmd);
                    }
                }
                ShellEvent::PasswordPrompt => {
                    if let Some(w) = self.writer.as_mut() {
                        w.set_sensitive(true);
                    }
                }
                ShellEvent::PasswordPromptEnded => {
                    if let Some(w) = self.writer.as_mut() {
                        w.set_sensitive(false);
                    }
                }
                _ => {}
            }
        }
    }

    fn finish(&mut self) {
        if std::mem::replace(&mut self.finished, true) {
            return;
        }
        let state = self.app.state::<AppState>();
        let logs = self.app.state::<LogState>();
        let dir = logs_dir(&state);
        let path = log_path(&dir, self.id);
        let had_log = self.writer.is_some();
        let keep = self
            .writer
            .as_ref()
            .is_some_and(LogWriter::has_visible_output);
        if let Some(w) = self.writer.take() {
            if !keep {
                drop(w);
                let _ = std::fs::remove_file(&path);
            } else if let Err(e) = w.finish() {
                tracing::warn!(error = %e, "could not end a session log");
            }
        }
        let bytes = std::fs::metadata(&path).map_or(0, |m| m.len());
        let history = std::mem::take(&mut self.history);
        let retention =
            crate::prefs::load::<LoggingPrefs>(&self.app, crate::prefs::LOGGING).retention();
        let saved = state.with_vault(|v| {
            if had_log {
                let mut idx = load_index(v)?;
                let ended_at = Some(now_ms());
                if !keep {
                    idx.logs.retain(|m| m.id != self.id);
                } else if let Some(m) = idx.logs.iter_mut().find(|m| m.id == self.id) {
                    m.ended_at = ended_at;
                    m.bytes = bytes;
                } else {
                    idx.logs.push(self.metadata(ended_at, bytes));
                }
                logs.stop(self.id);
                apply_retention(&mut idx, &dir, &logs.recording(), &retention);
                save_index(v, &idx)?;
            }
            if !history.is_empty() {
                let ts = now_ms() / 1000;
                update_history(v, self.host_id, |index| {
                    for cmd in &history {
                        index.record(cmd, Some(ts));
                    }
                })?;
                self.app.state::<CompletionState>().stored(self.host_id);
            }
            Ok(())
        });
        if had_log {
            // If the vault was locked first, the index repair saves the end (or drops the
            // entry of a deleted log) when the logs are listed next.
            logs.stop(self.id);
            if saved.is_ok() {
                notify_changed(&self.app);
            }
        }
    }
}

/// Adds a log being recorded to the index. Should the session have ended first, its end is
/// there already (see [`Inner::finish`]) and stays.
fn list_recording(app: &AppHandle, metadata: LogMetadata) {
    let state = app.state::<AppState>();
    let saved = state.with_vault(|v| {
        let mut idx = load_index(v)?;
        // The index repair leaves logs being recorded alone, so it is not there yet.
        if !idx.logs.iter().any(|m| m.id == metadata.id) {
            idx.logs.push(metadata);
        }
        save_index(v, &idx)
    });
    match saved {
        Ok(()) => notify_changed(app),
        // Listed when the session ends (see `finish`).
        Err(e) => tracing::warn!(error = %e, "could not list a new session log"),
    }
}

impl Drop for Inner {
    /// A session that ends without calling [`Recorder::finish`] (an error path, a panic in
    /// its task) still saves its log.
    fn drop(&mut self) {
        self.finish();
    }
}
