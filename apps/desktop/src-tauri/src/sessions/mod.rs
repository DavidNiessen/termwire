// SPDX-License-Identifier: GPL-3.0-or-later
//! Interactive terminal sessions (SSH, Mosh, Telnet, serial, local shell, container).
//!
//! Every session runs as a tokio task that owns its protocol connection. The UI talks to it
//! through an input queue (keystrokes, resizes) and receives [`SessionEvent`]s on a Tauri
//! channel. Prompts (host keys, keyboard-interactive auth) are request/response pairs keyed by
//! a prompt id.

pub mod types;

mod container;
#[cfg(desktop)]
pub(crate) mod local;
mod probe;
// Only detection is used on mobile (it finds nothing there).
#[cfg_attr(mobile, allow(dead_code))]
pub mod profiles;
mod record;
pub mod resolve;
pub mod serial;
mod ssh;
mod telnet;

use crate::error::{CmdError, CmdResult, ErrorCode};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::{mpsc, oneshot};
pub use types::*;

/// Input from the UI to a running session.
#[derive(Debug)]
pub enum Input {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Close,
}

type PromptMap = Arc<Mutex<HashMap<String, oneshot::Sender<PromptResponse>>>>;

struct Handle {
    input: mpsc::UnboundedSender<Input>,
    prompts: PromptMap,
    info: SessionInfo,
    blocks: Blocks,
    nonce: String,
}

/// A random nonce for a new session (32 hex digits). The shell integration scripts append it
/// to the command lines they report, so command lines printed by anything else (`cat`, a
/// remote banner) are not taken for commands the user ran.
fn new_nonce() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        // Without randomness no command line is trusted.
        return String::new();
    }
    b.iter().fold(String::with_capacity(32), |mut s, x| {
        use std::fmt::Write as _;
        let _ = write!(s, "{x:02x}");
        s
    })
}

/// Command blocks of a session, recorded from its output (see [`term_intel::BlockRecorder`]).
pub type Blocks = Arc<Mutex<term_intel::BlockRecorder>>;

/// What a session is connected to, for AI agents and the local AI.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionInfo {
    /// Tab-like label: the host's label, `user@host`, "Local" or the serial port.
    pub label: String,
    /// The saved host, if any.
    pub host_id: Option<String>,
    /// `ssh`, `local`, `quick`, `serial`, `container`.
    pub kind: &'static str,
    /// Unix milliseconds.
    pub opened_at: i64,
    /// Local terminals: the shell of the terminal profile (`powershell`, `zsh`, …).
    pub shell: Option<String>,
    /// Local terminals whose shell runs on another system (WSL), e.g. `Linux (WSL Ubuntu)`.
    pub os: Option<String>,
    /// Local terminals of a WSL profile: the distribution (its files are under
    /// `\\wsl.localhost\<name>`).
    pub wsl_distro: Option<String>,
}

impl SessionInfo {
    /// Describes `target` (the label of a saved host is looked up by the caller).
    pub fn for_target(target: &SessionTarget, host_label: Option<String>) -> Self {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        let (label, host_id, kind) = match target {
            SessionTarget::Host { host_id } => (
                host_label.unwrap_or_else(|| host_id.clone()),
                Some(host_id.clone()),
                "ssh",
            ),
            SessionTarget::Quick { host, username, .. } => (
                username
                    .as_ref()
                    .map_or_else(|| host.clone(), |u| format!("{u}@{host}")),
                None,
                "quick",
            ),
            SessionTarget::Local { .. } => ("Local".to_owned(), None, "local"),
            SessionTarget::Container { container, .. } => {
                (container.label.clone(), None, "container")
            }
            SessionTarget::Serial { path, .. } => (path.clone(), None, "serial"),
        };
        Self {
            label,
            host_id,
            kind,
            opened_at: now,
            shell: None,
            os: None,
            wsl_distro: None,
        }
    }
}

/// Registry of live sessions.
#[derive(Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<String, Handle>>,
}

/// Output batching: while output keeps coming, at most one IPC message per 8 ms.
const FLUSH_INTERVAL: Duration = Duration::from_millis(8);
const MAX_BATCH: usize = 64 * 1024;

/// Forwards terminal output from `rx` to `send` (which returns `false` once the UI is gone).
///
/// Output after a quiet spell, such as the echo of a keystroke, goes out at once together with
/// whatever is already queued: waiting for more would only delay what the user sees. While
/// output keeps coming, it is coalesced into at most one message per [`FLUSH_INTERVAL`] (and
/// [`MAX_BATCH`] bytes), so a flood does not turn into thousands of IPC messages.
async fn forward_output(
    mut rx: mpsc::UnboundedReceiver<Vec<u8>>,
    mut send: impl FnMut(&[u8]) -> bool,
) {
    let mut buf: Vec<u8> = Vec::with_capacity(MAX_BATCH);
    let mut last_flush: Option<tokio::time::Instant> = None;
    loop {
        let Some(first) = rx.recv().await else { break };
        buf.extend_from_slice(&first);
        while buf.len() < MAX_BATCH {
            match rx.try_recv() {
                Ok(more) => buf.extend_from_slice(&more),
                Err(_) => break,
            }
        }
        // Busy: the previous message went out less than an interval ago, so this one collects
        // what arrives until the interval is over.
        if let Some(prev) = last_flush {
            let deadline = prev + FLUSH_INTERVAL;
            while buf.len() < MAX_BATCH {
                match tokio::time::timeout_at(deadline, rx.recv()).await {
                    Ok(Some(more)) => buf.extend_from_slice(&more),
                    Ok(None) | Err(_) => break,
                }
            }
        }
        if !send(&buf) {
            break;
        }
        buf.clear();
        last_flush = Some(tokio::time::Instant::now());
    }
}

/// What a protocol backend uses to talk back to the UI.
#[derive(Clone)]
pub struct EventSink {
    channel: Channel<SessionEvent>,
    output: mpsc::UnboundedSender<Vec<u8>>,
    prompts: PromptMap,
    blocks: Blocks,
    nonce: Arc<str>,
}

impl EventSink {
    fn new(
        channel: Channel<SessionEvent>,
        prompts: PromptMap,
        blocks: Blocks,
        nonce: Arc<str>,
    ) -> Self {
        let (tx, rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let out_channel = channel.clone();
        tauri::async_runtime::spawn(forward_output(rx, move |buf| {
            let data = STANDARD.encode(buf);
            out_channel.send(SessionEvent::Output { data }).is_ok()
        }));
        Self {
            channel,
            output: tx,
            prompts,
            blocks,
            nonce,
        }
    }

    /// The session's shell integration nonce (empty: no command line is trusted).
    pub fn nonce(&self) -> &str {
        &self.nonce
    }

    /// Queues terminal output.
    pub fn output(&self, data: &[u8]) {
        if !data.is_empty() {
            self.blocks.lock().feed(data, now_ms());
            let _ = self.output.send(data.to_vec());
        }
    }

    /// Sends a non-output event.
    pub fn event(&self, event: SessionEvent) {
        let _ = self.channel.send(event);
    }

    pub fn status(&self, status: SessionPhase) {
        self.event(SessionEvent::Status { status });
    }

    pub fn closed(&self, reason: Option<String>, error: bool) {
        self.event(SessionEvent::Closed { reason, error });
    }

    /// Sends a prompt built by `make` (which receives the prompt id) and waits for the answer.
    pub async fn ask(&self, make: impl FnOnce(String) -> SessionEvent) -> Option<PromptResponse> {
        let id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = oneshot::channel();
        self.prompts.lock().insert(id.clone(), tx);
        self.event(make(id.clone()));
        let answer = tokio::time::timeout(Duration::from_mins(10), rx).await;
        self.prompts.lock().remove(&id);
        answer.ok().and_then(Result::ok)
    }
}

impl SessionManager {
    /// Registers a new session and returns its id, input receiver and event sink.
    pub fn register(
        &self,
        channel: Channel<SessionEvent>,
        info: SessionInfo,
    ) -> (String, mpsc::UnboundedReceiver<Input>, EventSink) {
        let id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = mpsc::unbounded_channel();
        let prompts: PromptMap = Arc::default();
        let nonce = new_nonce();
        let blocks: Blocks = Arc::new(Mutex::new(term_intel::BlockRecorder::with_nonce(&nonce)));
        // First, so the UI knows it before any output.
        let _ = channel.send(SessionEvent::ShellNonce {
            nonce: nonce.clone(),
        });
        let sink = EventSink::new(
            channel,
            prompts.clone(),
            blocks.clone(),
            Arc::from(nonce.as_str()),
        );
        self.sessions.lock().insert(
            id.clone(),
            Handle {
                input: tx,
                prompts,
                info,
                blocks,
                nonce,
            },
        );
        (id, rx, sink)
    }

    /// Open sessions with what they are connected to, oldest first.
    pub fn list(&self) -> Vec<(String, SessionInfo, Blocks)> {
        let mut v: Vec<_> = self
            .sessions
            .lock()
            .iter()
            .map(|(id, h)| (id.clone(), h.info.clone(), h.blocks.clone()))
            .collect();
        v.sort_by_key(|(_, i, _)| i.opened_at);
        v
    }

    /// The session `id` with its info and blocks.
    pub fn get(&self, id: &str) -> Option<(SessionInfo, Blocks)> {
        self.sessions
            .lock()
            .get(id)
            .map(|h| (h.info.clone(), h.blocks.clone()))
    }

    /// The shell integration nonce of session `id`.
    pub fn nonce(&self, id: &str) -> Option<String> {
        self.sessions.lock().get(id).map(|h| h.nonce.clone())
    }

    pub fn remove(&self, id: &str) {
        self.sessions.lock().remove(id);
    }

    /// Number of open sessions.
    pub fn count(&self) -> usize {
        self.sessions.lock().len()
    }

    pub fn send(&self, id: &str, input: Input) -> CmdResult<()> {
        let guard = self.sessions.lock();
        let h = guard
            .get(id)
            .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
        h.input
            .send(input)
            .map_err(|_| CmdError::new(ErrorCode::NotFound, "session has ended"))
    }

    pub fn respond(&self, id: &str, prompt_id: &str, response: PromptResponse) -> CmdResult<()> {
        let tx = {
            let guard = self.sessions.lock();
            let h = guard
                .get(id)
                .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
            h.prompts.lock().remove(prompt_id)
        };
        let tx = tx.ok_or_else(|| CmdError::new(ErrorCode::NotFound, "prompt expired"))?;
        let _ = tx.send(response);
        Ok(())
    }

    /// Closes every session (e.g. when the vault locks).
    pub fn close_all(&self) {
        for h in self.sessions.lock().values() {
            let _ = h.input.send(Input::Close);
        }
    }
}

/// Spawns the backend for `target`.
pub fn spawn(
    app: &tauri::AppHandle,
    id: String,
    request: OpenSessionRequest,
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    let (cols, rows) = (request.cols, request.rows);
    match request.target {
        #[cfg(desktop)]
        SessionTarget::Local {
            cwd,
            profile_id,
            command: None,
        } => local::spawn(app, id, cwd, profile_id, cols, rows, input, sink),
        #[cfg(desktop)]
        SessionTarget::Local {
            cwd,
            command: Some(command),
            ..
        } => local::spawn_command(app, id, command, cwd, cols, rows, input, sink),
        #[cfg(mobile)]
        SessionTarget::Local { .. } => Err(CmdError::new(
            ErrorCode::Unsupported,
            "local terminals are not available on this platform",
        )),
        SessionTarget::Host { host_id } => {
            let plan = resolve::plan_for_host(app, &host_id)?;
            launch(app, id, plan, cols, rows, input, sink)
        }
        SessionTarget::Quick {
            host,
            port,
            username,
        } => {
            let plan = resolve::plan_for_quick(app, host, port, username)?;
            launch(app, id, plan, cols, rows, input, sink)
        }
        SessionTarget::Container {
            place,
            container: c,
            action,
        } => container::spawn(app, id, place, c, action, (cols, rows), input, sink),
        SessionTarget::Serial { .. } => serial::spawn(app, id, request.target, input, sink),
    }
}

fn launch(
    app: &tauri::AppHandle,
    id: String,
    plan: resolve::Plan,
    cols: u16,
    rows: u16,
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    match plan {
        resolve::Plan::Telnet(t) => {
            telnet::spawn(app, id, t, cols, rows, input, sink);
            Ok(())
        }
        resolve::Plan::Ssh(s) => ssh::spawn(app, id, *s, cols, rows, input, sink),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Removes a finished session from the manager.
pub fn finish(app: &tauri::AppHandle, id: &str) {
    use tauri::Manager;
    if let Some(m) = app.try_state::<SessionManager>() {
        m.remove(id);
    }
    if let Some(c) = app.try_state::<crate::commands::complete::CompletionState>() {
        c.detach(id);
    }
    crate::mobile::update_keep_alive(app);
}

#[cfg(test)]
mod tests {
    use super::{FLUSH_INTERVAL, forward_output};
    use std::time::Duration;
    use tokio::sync::mpsc;
    use tokio::time::Instant;

    /// Runs [`forward_output`]; returns its input and what it sends.
    fn forwarder() -> (
        mpsc::UnboundedSender<Vec<u8>>,
        mpsc::UnboundedReceiver<Vec<u8>>,
    ) {
        let (tx, rx) = mpsc::unbounded_channel();
        let (out_tx, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(forward_output(rx, move |b| out_tx.send(b.to_vec()).is_ok()));
        (tx, out_rx)
    }

    #[tokio::test(start_paused = true)]
    async fn sends_output_after_a_quiet_spell_at_once() {
        let (tx, mut out) = forwarder();
        tokio::time::sleep(Duration::from_secs(1)).await;
        for echo in [b"l".to_vec(), b"s".to_vec()] {
            let start = Instant::now();
            tx.send(echo.clone()).expect("send");
            assert_eq!(out.recv().await, Some(echo));
            // (Time is paused: any timer would have moved it on.)
            assert_eq!(Instant::now(), start);
            tokio::time::sleep(FLUSH_INTERVAL * 4).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn coalesces_a_flood() {
        let (tx, mut out) = forwarder();
        tx.send(b"a".to_vec()).expect("send");
        tx.send(b"b".to_vec()).expect("send");
        assert_eq!(out.recv().await, Some(b"ab".to_vec()));
        let first = Instant::now();
        tx.send(b"c".to_vec()).expect("send");
        tokio::time::sleep(Duration::from_millis(3)).await;
        tx.send(b"d".to_vec()).expect("send");
        assert_eq!(out.recv().await, Some(b"cd".to_vec()));
        assert_eq!(Instant::now(), first + FLUSH_INTERVAL);
    }

    #[tokio::test(start_paused = true)]
    async fn sends_what_is_left_when_the_session_ends() {
        let (tx, mut out) = forwarder();
        tx.send(b"a".to_vec()).expect("send");
        assert_eq!(out.recv().await, Some(b"a".to_vec()));
        tx.send(b"bye".to_vec()).expect("send");
        drop(tx);
        assert_eq!(out.recv().await, Some(b"bye".to_vec()));
        assert_eq!(out.recv().await, None);
    }
}
