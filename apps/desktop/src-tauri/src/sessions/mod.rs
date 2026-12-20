// SPDX-License-Identifier: GPL-3.0-or-later
//! Interactive terminal sessions (SSH, Mosh, Telnet, serial, local shell, container).
//!
//! Every session runs as a tokio task that owns its protocol connection. The UI talks to it
//! through an input queue (keystrokes, resizes) and receives [`SessionEvent`]s on a Tauri
//! channel. Prompts (host keys, keyboard-interactive auth) are request/response pairs keyed by
//! a prompt id.

pub mod types;

pub(crate) mod backlog;
mod container;
pub(crate) mod flow;
#[cfg(desktop)]
pub(crate) mod hosted;
pub(crate) mod ipc;
pub mod jobs;
#[cfg(desktop)]
pub(crate) mod local;
mod probe;
pub(crate) mod process_tree;
// Only detection is used on mobile (it finds nothing there).
#[cfg_attr(mobile, allow(dead_code))]
pub mod profiles;
mod record;
pub mod resolve;
pub mod serial;
mod ssh;
mod telnet;

use crate::error::{CmdError, CmdResult, ErrorCode};
pub use ipc::SessionChannel;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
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
    status: StatusSignal,
    /// Label of the window that opened it.
    window: String,
    control: Arc<crate::control::SessionControl>,
    resume: ResumeSlot,
    keep: Arc<AtomicBool>,
    /// The terminal's events (for its background blocks', see [`jobs`]).
    sink: EventSink,
    /// The terminal's size, which its background blocks get.
    size: Arc<Mutex<(u16, u16)>>,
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

/// A random control key for a new session (64 hex digits, see [`term_intel::control`]): the
/// shell integration's `tw` proves with it that a request comes from the shell. Empty when
/// there is no randomness (then no request is trusted).
fn new_key() -> String {
    let mut b = [0u8; 32];
    if getrandom::fill(&mut b).is_err() {
        return String::new();
    }
    b.iter().fold(String::with_capacity(64), |mut s, x| {
        use std::fmt::Write as _;
        let _ = write!(s, "{x:02x}");
        s
    })
}

/// Command blocks of a session, recorded from its output (see [`term_intel::BlockRecorder`]).
pub type Blocks = Arc<Mutex<term_intel::BlockRecorder>>;

/// A random token for program resume reports (48 hex digits, see [`term_intel::resume`]), or
/// `None` without randomness.
fn new_resume_token() -> Option<String> {
    let mut b = [0u8; 24];
    getrandom::fill(&mut b).ok()?;
    Some(b.iter().fold(String::with_capacity(48), |mut s, x| {
        use std::fmt::Write as _;
        let _ = write!(s, "{x:02x}");
        s
    }))
}

/// Program resume (`OSC 7577`) in a session: the token its programs got and the programs that
/// registered. The token stays in the core: it goes to the shell's environment (or, over SSH,
/// into the shell integration script the core sends), never to the UI.
struct Resume {
    tracker: term_intel::resume::ResumeTracker,
    /// A local terminal: its processes are on this computer.
    local: bool,
    /// The local terminal's first process: a record of it is started in its place.
    first_pid: Option<u32>,
    /// What the UI was told last.
    told: Option<ResumeProgram>,
}

impl Resume {
    /// The program to resume the terminal with now.
    fn chosen(&self) -> Option<ResumeProgram> {
        let local = self.local;
        let record = self
            .tracker
            .choose(|a, b| local && process_tree::is_ancestor(a, b))?;
        Some(ResumeProgram {
            argv: record.argv.clone(),
            cwd: record.cwd.clone(),
            first: local && self.first_pid == Some(record.pid),
        })
    }
}

/// A session's program resume state; `None` while resuming is off for it.
type ResumeSlot = Arc<Mutex<Option<Resume>>>;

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

/// What a session queues for its UI: output, or an event that goes out after the output
/// queued before it.
#[derive(Debug)]
pub(crate) enum Out<E = SessionEvent> {
    Data(Vec<u8>),
    Event(E),
    /// Fired once what was queued before it went out (dropped if the UI went first).
    Mark(oneshot::Sender<()>),
}

/// Why [`forward_output`] stopped.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Ended {
    /// Every sender is gone and everything queued went out.
    Drained,
    /// The UI is gone.
    UiGone,
}

/// Passes on an item that is not output; `false` once the UI is gone.
fn pass<E>(item: Out<E>, send_event: &mut impl FnMut(E) -> bool) -> bool {
    match item {
        Out::Event(e) => send_event(e),
        Out::Mark(sent) => {
            let _ = sent.send(());
            true
        }
        // Output is batched by the caller.
        Out::Data(_) => true,
    }
}

/// Forwards what is queued on `rx` in order: output as raw messages that start with `header`
/// (to `send_data`), events as they are (to `send_event`). Both return `false` once the UI is
/// gone. Returns why it stopped.
///
/// Output after a quiet spell, such as the echo of a keystroke, goes out at once together with
/// whatever is already queued: waiting for more would only delay what the user sees. While
/// output keeps coming, it is coalesced into at most one message per [`FLUSH_INTERVAL`] (and
/// [`MAX_BATCH`] bytes), so a flood does not turn into thousands of IPC messages. An event
/// (or a mark) sends the output before it first.
async fn forward_output<E>(
    mut rx: mpsc::UnboundedReceiver<Out<E>>,
    header: &[u8],
    mut send_data: impl FnMut(Vec<u8>) -> bool,
    mut send_event: impl FnMut(E) -> bool,
) -> Ended {
    let mut last_flush: Option<tokio::time::Instant> = None;
    loop {
        let first = match rx.recv().await {
            None => return Ended::Drained,
            Some(Out::Data(d)) => d,
            Some(other) => {
                if !pass(other, &mut send_event) {
                    return Ended::UiGone;
                }
                continue;
            }
        };
        let mut buf = Vec::with_capacity(header.len() + first.len());
        buf.extend_from_slice(header);
        buf.extend_from_slice(&first);
        drop(first);
        let full = |buf: &Vec<u8>| buf.len() - header.len() >= MAX_BATCH;
        let mut next = None;
        while !full(&buf) {
            match rx.try_recv() {
                Ok(Out::Data(more)) => buf.extend_from_slice(&more),
                Ok(other) => {
                    next = Some(other);
                    break;
                }
                Err(_) => break,
            }
        }
        // Busy: the previous message went out less than an interval ago, so this one collects
        // what arrives until the interval is over.
        if let Some(prev) = last_flush
            && next.is_none()
        {
            let deadline = prev + FLUSH_INTERVAL;
            while !full(&buf) {
                match tokio::time::timeout_at(deadline, rx.recv()).await {
                    Ok(Some(Out::Data(more))) => buf.extend_from_slice(&more),
                    Ok(Some(other)) => {
                        next = Some(other);
                        break;
                    }
                    Ok(None) | Err(_) => break,
                }
            }
        }
        if !send_data(buf) {
            return Ended::UiGone;
        }
        last_flush = Some(tokio::time::Instant::now());
        if let Some(item) = next
            && !pass(item, &mut send_event)
        {
            return Ended::UiGone;
        }
    }
}

/// Least time between two status updates of one session sent to the UI: a program reporting
/// in a loop does not turn into an IPC message per report.
const STATUS_INTERVAL: Duration = Duration::from_millis(100);

/// Tells a session's status forwarder (see [`forward_status`]) that its records changed.
#[derive(Clone)]
struct StatusSignal {
    /// A change waits to be sent: further ones join it.
    pending: Arc<AtomicBool>,
    tx: mpsc::UnboundedSender<()>,
}

impl StatusSignal {
    /// Starts forwarding the status records of `blocks` to `channel`; it ends once every
    /// signal is gone (the session ended) or the UI is.
    fn spawn(channel: SessionChannel, blocks: Blocks) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let pending = Arc::new(AtomicBool::new(false));
        tauri::async_runtime::spawn(forward_status(rx, pending.clone(), move || {
            let ProgramStatusSnapshot { version, records } =
                ProgramStatusSnapshot::of(blocks.lock().status());
            channel.event(&SessionEvent::ProgramStatus { version, records })
        }));
        Self { pending, tx }
    }

    fn changed(&self) {
        if !self.pending.swap(true, Ordering::AcqRel) {
            let _ = self.tx.send(());
        }
    }
}

/// Sends the status records (`send`, which returns `false` once the UI is gone) after each
/// change signalled on `rx`: at once after a quiet spell, then at most once per
/// [`STATUS_INTERVAL`], always with the records as they are when it is sent.
async fn forward_status(
    mut rx: mpsc::UnboundedReceiver<()>,
    pending: Arc<AtomicBool>,
    mut send: impl FnMut() -> bool,
) {
    while rx.recv().await.is_some() {
        pending.store(false, Ordering::Release);
        if !send() {
            break;
        }
        tokio::time::sleep(STATUS_INTERVAL).await;
    }
}

/// What a protocol backend uses to talk back to the UI.
#[derive(Clone)]
pub struct EventSink {
    channel: SessionChannel,
    /// Output and events, in order (see [`forward_output`]).
    queue: mpsc::UnboundedSender<Out>,
    flow: Arc<flow::Flow>,
    prompts: PromptMap,
    blocks: Blocks,
    nonce: Arc<str>,
    status: StatusSignal,
    control: Arc<crate::control::SessionControl>,
    resume: ResumeSlot,
    /// Set when the session is to be left running where it can be (see [`Self::keeps_running`]).
    keep: Arc<AtomicBool>,
    /// It may run in the session host (not a quick terminal, see [`Self::may_keep_running`]).
    hostable: bool,
}

/// Starts forwarding what is queued on the returned sender to `channel` (see
/// [`forward_output`]), output as raw messages that start with `header`; with `after`, only
/// once that fires (or is dropped). Once the UI is gone, `flow` waits no more. A forwarder that
/// merely ran out of senders (a background block that ended) leaves `flow` as it is: the
/// terminal's other forwarders still count on it.
fn spawn_forwarder(
    channel: SessionChannel,
    header: Vec<u8>,
    flow: Arc<flow::Flow>,
    after: Option<oneshot::Receiver<()>>,
) -> mpsc::UnboundedSender<Out> {
    let (tx, rx) = mpsc::unbounded_channel::<Out>();
    tauri::async_runtime::spawn(async move {
        if let Some(after) = after {
            let _ = after.await;
        }
        let events = channel.clone();
        let ended = forward_output(rx, &header, |buf| channel.raw(buf), |e| events.event(&e)).await;
        if ended == Ended::UiGone {
            flow.close();
        }
    });
    tx
}

impl EventSink {
    #[allow(clippy::too_many_arguments)]
    fn new(
        channel: SessionChannel,
        prompts: PromptMap,
        blocks: Blocks,
        nonce: Arc<str>,
        status: StatusSignal,
        control: Arc<crate::control::SessionControl>,
        resume: ResumeSlot,
        keep: Arc<AtomicBool>,
        hostable: bool,
    ) -> Self {
        let flow = Arc::new(flow::Flow::default());
        let queue = spawn_forwarder(channel.clone(), vec![ipc::TERMINAL], flow.clone(), None);
        Self {
            channel,
            queue,
            flow,
            prompts,
            blocks,
            nonce,
            status,
            control,
            resume,
            keep,
            hostable,
        }
    }

    /// Whether a local terminal of this session may run in the session host, to keep running
    /// while the app is closed. Not the quick terminal's: it is not reopened on start, so its
    /// shell would be left running with no tab to come back to (it starts a new one each time
    /// the app starts anyway).
    #[cfg_attr(mobile, allow(dead_code))]
    pub fn may_keep_running(&self) -> bool {
        self.hostable
    }

    /// Whether the session is closed because the vault locks or the app quits rather than
    /// because its tab closed: a local terminal in the session host then keeps running there.
    pub fn keeps_running(&self) -> bool {
        self.keep.load(Ordering::SeqCst)
    }

    /// Turns program resume off for this session (the session host keeps its records).
    pub fn disable_resume(&self) {
        *self.resume.lock() = None;
    }

    /// The session's shell integration nonce (empty: no command line is trusted).
    pub fn nonce(&self) -> &str {
        &self.nonce
    }

    /// The session's terminal control: its key and id for the shell (see
    /// [`term_intel::scripts::Control`]), `None` without a key.
    #[cfg_attr(mobile, allow(dead_code))]
    pub fn control(&self) -> Option<term_intel::scripts::Control<'_>> {
        self.control.vars()
    }

    /// Queues terminal output. The session's reading waits on [`Self::writable`] (or
    /// [`Self::wait_writable`]) before reading more.
    pub fn output(&self, data: Vec<u8>) {
        if data.is_empty() {
            return;
        }
        self.scan(&data);
        self.flow.sent(data.len());
        let _ = self.queue.send(Out::Data(data));
    }

    /// Output that was read but is not shown (see [`backlog`]): its marks and reports still
    /// count.
    pub fn skipped(&self, data: &[u8]) {
        self.scan(data);
    }

    /// Takes the command marks, status and resume reports in `data`.
    fn scan(&self, data: &[u8]) {
        let now = now_ms();
        let mut changed = false;
        let (status_changed, notices) = {
            let mut resume = self.resume.lock();
            let mut blocks = self.blocks.lock();
            let before = blocks.status().version();
            match resume.as_mut() {
                // Program resume reports (and the shell's command marks) from the same scan.
                Some(r) => blocks.feed_with_osc(data, now, |payload| {
                    changed |= r.tracker.feed_osc(payload, unix_secs(now));
                }),
                None => blocks.feed(data, now),
            }
            (blocks.status().version() != before, blocks.take_notices())
        };
        if !notices.is_empty() {
            self.control.notices(notices);
        }
        if changed {
            self.tell_resume();
        }
        if status_changed {
            self.status.changed();
        }
    }

    /// Turns program resume on for this session (`local`: a terminal on this computer) and
    /// returns the token to give its shell (`OSC7577_TOKEN`); `None` without randomness.
    pub fn enable_resume(&self, local: bool) -> Option<String> {
        let token = new_resume_token()?;
        let tracker = term_intel::resume::ResumeTracker::new(&token)?;
        *self.resume.lock() = Some(Resume {
            tracker,
            local,
            first_pid: None,
            told: None,
        });
        Some(token)
    }

    /// The local terminal's first process (see [`ResumeProgram::first`]).
    pub fn set_first_process(&self, pid: Option<u32>) {
        if let Some(r) = self.resume.lock().as_mut() {
            r.first_pid = pid;
        }
    }

    /// Whether program resume is on for this session.
    pub fn resumes(&self) -> bool {
        self.resume.lock().is_some()
    }

    /// Forgets the records of programs that are no longer running (local terminals).
    pub fn prune_resume(&self) {
        let changed =
            self.resume.lock().as_mut().is_some_and(|r| {
                r.local && r.tracker.retain(|rec| process_tree::is_running(rec.pid))
            });
        if changed {
            self.tell_resume();
        }
    }

    /// Tells the UI the program to resume with, if it changed.
    fn tell_resume(&self) {
        let program = {
            let mut guard = self.resume.lock();
            let Some(r) = guard.as_mut() else { return };
            let chosen = r.chosen();
            if chosen == r.told {
                return;
            }
            r.told.clone_from(&chosen);
            chosen
        };
        self.event(SessionEvent::ProgramResume { program });
    }

    /// Sends a non-output event, after the output queued before it.
    pub fn event(&self, event: SessionEvent) {
        let _ = self.queue.send(Out::Event(event));
    }

    /// Waits while the UI is behind with the output (see [`flow`]). Cancel safe.
    pub async fn writable(&self) {
        self.flow.ready().await;
    }

    /// Whether the UI keeps up now: [`Self::writable`] would not wait.
    pub fn writable_now(&self) -> bool {
        self.flow.is_ready()
    }

    /// Hands what waits in `backlog` to the UI while it keeps up.
    pub fn output_from(&self, backlog: &mut backlog::Backlog) {
        while !backlog.is_empty() && self.writable_now() {
            if let Some(data) = backlog.pop() {
                self.output(data);
            }
        }
    }

    /// Hands everything in `backlog` to the UI (the session ends).
    pub fn output_all(&self, backlog: &mut backlog::Backlog) {
        while let Some(data) = backlog.pop() {
            self.output(data);
        }
    }

    /// [`Self::writable`], blocking the thread (the PTY reader threads).
    #[cfg_attr(mobile, allow(dead_code))]
    pub fn wait_writable(&self) {
        self.flow.wait_blocking();
    }

    /// The UI parsed `bytes` of the output (see [`flow`]).
    pub fn ack(&self, bytes: usize) {
        self.flow.ack(bytes);
    }

    /// Tells the UI background block `job` started and starts forwarding its output (see
    /// [`jobs`]), which counts toward this session's flow control. Its output has a queue of
    /// its own, which goes out only once the UI was told: the UI never gets output of a block
    /// it does not know yet.
    pub(crate) fn job_started(&self, job: jobs::JobInfo) -> JobOutput {
        let header = ipc::job_header(&job.id);
        let (told, after) = oneshot::channel();
        self.event(SessionEvent::JobStarted { job });
        let _ = self.queue.send(Out::Mark(told));
        JobOutput {
            queue: spawn_forwarder(self.channel.clone(), header, self.flow.clone(), Some(after)),
            flow: self.flow.clone(),
        }
    }

    /// Where this terminal's background blocks run (see [`jobs`]): from now on, its shell
    /// integration sends commands to the background there.
    pub fn set_place(&self, place: jobs::Place) {
        self.control.set_place(Some(place));
    }

    /// Where this terminal's background blocks run, if anywhere.
    pub fn place(&self) -> Option<jobs::Place> {
        self.control.place()
    }

    pub fn status(&self, status: SessionPhase) {
        self.event(SessionEvent::Status { status });
    }

    /// Tells the UI the session ended, after the output queued before.
    pub fn closed(&self, reason: Option<String>, error: bool) {
        // Its programs ended with it (the UI drops their live records itself).
        self.blocks.lock().status_mut().process_exited();
        self.event(SessionEvent::Closed { reason, error });
        // Whatever is still read goes out without waiting for the UI.
        self.flow.close();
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

/// Where a background block's output goes (see [`EventSink::job_started`]).
pub(crate) struct JobOutput {
    queue: mpsc::UnboundedSender<Out>,
    flow: Arc<flow::Flow>,
}

impl JobOutput {
    /// Queues output.
    pub fn output(&self, data: Vec<u8>) {
        if data.is_empty() {
            return;
        }
        self.flow.sent(data.len());
        let _ = self.queue.send(Out::Data(data));
    }

    /// Sends an event after the output queued before it.
    pub fn event(&self, event: SessionEvent) {
        let _ = self.queue.send(Out::Event(event));
    }
}

/// What a session attaching to a terminal of the session host takes over from the session
/// that started it, as its shell has them in its environment: its id (`TERMWIRE_TERMINAL`,
/// unless an open session has it), its shell integration nonce and its terminal control key.
#[derive(Default)]
pub struct Takeover {
    pub id: Option<String>,
    pub nonce: Option<String>,
    pub control_key: Option<String>,
}

/// The id of a new session: `wanted` (taken over, see [`Takeover`]) if it is a session id and
/// no open session (`taken`) has it, else a new one.
fn session_id(wanted: Option<String>, taken: impl Fn(&str) -> bool) -> String {
    wanted
        .filter(|id| uuid::Uuid::parse_str(id).is_ok() && !taken(id))
        .unwrap_or_else(|| uuid::Uuid::now_v7().to_string())
}

impl SessionManager {
    /// Registers a new session and returns its id, input receiver and event sink. A session
    /// attaching to a terminal of the session host takes over what its shell has from the
    /// session that started it (see [`Takeover`]).
    pub fn register(
        &self,
        app: &tauri::AppHandle,
        channel: SessionChannel,
        info: SessionInfo,
        window: &str,
        takeover: Option<Takeover>,
        size: (u16, u16),
    ) -> (String, mpsc::UnboundedReceiver<Input>, EventSink) {
        let Takeover {
            id: old_id,
            nonce,
            control_key,
        } = takeover.unwrap_or_default();
        // Held until the session is in: the id taken over cannot be taken twice.
        let mut sessions = self.sessions.lock();
        let id = session_id(old_id, |id| sessions.contains_key(id));
        let (tx, rx) = mpsc::unbounded_channel();
        let prompts: PromptMap = Arc::default();
        let nonce = nonce.unwrap_or_else(new_nonce);
        let key = control_key
            .filter(|k| term_intel::control::valid_key(k))
            .unwrap_or_else(new_key);
        let control = Arc::new(crate::control::SessionControl::new(
            app.clone(),
            id.clone(),
            key,
            new_key(),
        ));
        let blocks: Blocks = Arc::new(Mutex::new(term_intel::BlockRecorder::with_nonce(&nonce)));
        let resume: ResumeSlot = Arc::default();
        let keep = Arc::new(AtomicBool::new(false));
        // First, so the UI knows it before any output.
        channel.event(&SessionEvent::ShellNonce {
            nonce: nonce.clone(),
        });
        let status = StatusSignal::spawn(channel.clone(), blocks.clone());
        let sink = EventSink::new(
            channel,
            prompts.clone(),
            blocks.clone(),
            Arc::from(nonce.as_str()),
            status.clone(),
            control.clone(),
            resume.clone(),
            keep.clone(),
            window != crate::quick::LABEL,
        );
        sessions.insert(
            id.clone(),
            Handle {
                input: tx,
                prompts,
                info,
                blocks,
                nonce,
                status,
                window: window.to_owned(),
                control,
                resume,
                keep,
                sink: sink.clone(),
                size: Arc::new(Mutex::new(size)),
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

    /// The user has seen session `id`: its `done` and `error` status records go. Returns the
    /// records left.
    pub fn status_seen(&self, id: &str) -> CmdResult<ProgramStatusSnapshot> {
        let (blocks, signal) = self
            .sessions
            .lock()
            .get(id)
            .map(|h| (h.blocks.clone(), h.status.clone()))
            .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
        let mut b = blocks.lock();
        let changed = b.status_mut().mark_seen();
        let snapshot = ProgramStatusSnapshot::of(b.status());
        drop(b);
        if changed {
            // Its terminal has them from here; others listening learn it the usual way.
            signal.changed();
        }
        Ok(snapshot)
    }

    /// The terminal control of session `id`.
    pub fn control(&self, id: &str) -> Option<Arc<crate::control::SessionControl>> {
        self.sessions.lock().get(id).map(|h| h.control.clone())
    }

    /// The program resume token of session `id`, if resuming is on for it. For the core only
    /// (the shell integration script it sends): never returned to the UI.
    pub fn resume_token(&self, id: &str) -> Option<String> {
        let resume = self.sessions.lock().get(id)?.resume.clone();
        let token = resume.lock().as_ref()?.tracker.token().to_owned();
        Some(token)
    }

    pub fn remove(&self, id: &str) {
        if let Some(h) = self.sessions.lock().remove(id) {
            h.control.closed();
        }
    }

    /// Number of open sessions.
    pub fn count(&self) -> usize {
        self.sessions.lock().len()
    }

    /// The events and size of terminal `id`, for a background block of it.
    pub fn for_job(&self, id: &str) -> Option<(EventSink, (u16, u16))> {
        self.sessions
            .lock()
            .get(id)
            .map(|h| (h.sink.clone(), *h.size.lock()))
    }

    pub fn send(&self, id: &str, input: Input) -> CmdResult<()> {
        let guard = self.sessions.lock();
        let h = guard
            .get(id)
            .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
        if let Input::Resize { cols, rows } = input {
            *h.size.lock() = (cols, rows);
        }
        h.input
            .send(input)
            .map_err(|_| CmdError::new(ErrorCode::NotFound, "session has ended"))
    }

    /// The UI parsed `bytes` of session `id`'s output, its background blocks' included (see
    /// [`flow`]). Late acknowledgements of a session that ended meanwhile are ignored.
    pub fn ack(&self, id: &str, bytes: usize) {
        if let Some(h) = self.sessions.lock().get(id) {
            h.sink.ack(bytes);
        }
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

    /// Closes the sessions window `label` opened (it is going away).
    #[cfg_attr(mobile, allow(dead_code))]
    pub fn close_window(&self, label: &str) {
        for h in self.sessions.lock().values().filter(|h| h.window == label) {
            let _ = h.input.send(Input::Close);
        }
    }

    /// Closes every session (when the vault locks or the app quits). Local terminals in the
    /// session host are only detached: they keep running there, to be attached to again.
    pub fn close_all(&self) {
        for h in self.sessions.lock().values() {
            h.keep.store(true, Ordering::SeqCst);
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
            ..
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

/// Unix seconds of Unix milliseconds `ms` (0 before 1970).
fn unix_secs(ms: i64) -> u64 {
    u64::try_from(ms / 1000).unwrap_or(0)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Removes a finished session from the manager.
pub fn finish(app: &tauri::AppHandle, id: &str) {
    use tauri::Manager;
    if let Some(a) = app.try_state::<Arc<crate::agent::AgentState>>() {
        a.session_ended(id);
    }
    if let Some(c) = app.try_state::<crate::commands::complete::CompletionState>() {
        c.detach(id);
    }
    if let Some(p) = app.try_state::<crate::commands::ports::PortsState>() {
        p.detach(app, id);
    }
    // Its background blocks end with it, unless it keeps running in the session host.
    if let (Some(m), Some(j)) = (
        app.try_state::<SessionManager>(),
        app.try_state::<jobs::Jobs>(),
    ) {
        let kept = m.for_job(id).is_some_and(|(sink, _)| {
            sink.keeps_running() && matches!(sink.place(), Some(p) if p.is_hosted())
        });
        j.terminal_ended(id, kept);
    }
    // Last: a session attaching to the same terminal of the session host may take the id over
    // once it is free (see [`Takeover`]).
    if let Some(m) = app.try_state::<SessionManager>() {
        m.remove(id);
    }
    crate::mobile::update_keep_alive(app);
}

/// Waits for `connect` (connecting, which may ask for a host key or a password) unless the
/// tab closes first (`Close`, or the input is gone): then `None`, and `connect` is dropped,
/// which takes its prompts away. Input that comes meanwhile (keys typed, resizes) is kept for
/// the session, in the returned input.
async fn connect_or_close<T>(
    mut input: mpsc::UnboundedReceiver<Input>,
    connect: impl std::future::Future<Output = T>,
) -> Option<(T, mpsc::UnboundedReceiver<Input>)> {
    let mut connect = std::pin::pin!(connect);
    let mut held = Vec::new();
    let done = loop {
        tokio::select! {
            done = &mut connect => break done,
            msg = input.recv() => match msg {
                Some(Input::Close) | None => return None,
                Some(other) => held.push(other),
            },
        }
    };
    if held.is_empty() {
        return Some((done, input));
    }
    // What came meanwhile first, then the rest.
    let (tx, rx) = mpsc::unbounded_channel();
    for msg in held {
        let _ = tx.send(msg);
    }
    tauri::async_runtime::spawn(async move {
        while let Some(msg) = input.recv().await {
            if tx.send(msg).is_err() {
                break;
            }
        }
    });
    Some((done, rx))
}

#[cfg(test)]
mod tests {
    use super::{
        Ended, FLUSH_INTERVAL, Input, Out, STATUS_INTERVAL, SessionChannel, connect_or_close, flow,
        forward_output, forward_status, session_id, spawn_forwarder,
    };
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;
    use tokio::sync::mpsc;
    use tokio::time::Instant;

    /// Output queued by the tests.
    struct Queue(mpsc::UnboundedSender<Out<&'static str>>);

    impl Queue {
        fn send(&self, data: Vec<u8>) -> Result<(), ()> {
            self.0.send(Out::Data(data)).map_err(drop)
        }
    }

    /// Runs [`forward_output`] (with a one byte header, left out of what it returns); returns
    /// its input and the output it sends.
    fn forwarder() -> (Queue, mpsc::UnboundedReceiver<Vec<u8>>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let (out_tx, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            forward_output(
                rx,
                &[7],
                |b| {
                    assert_eq!(b[0], 7);
                    out_tx.send(b[1..].to_vec()).is_ok()
                },
                |_| true,
            )
            .await;
        });
        (Queue(tx), out_rx)
    }

    #[tokio::test(start_paused = true)]
    async fn events_go_out_after_the_output_before_them() {
        let (tx, rx) = mpsc::unbounded_channel();
        let (out_tx, mut out) = mpsc::unbounded_channel();
        let events = out_tx.clone();
        tokio::spawn(async move {
            forward_output(
                rx,
                &[],
                |b| out_tx.send(String::from_utf8(b).expect("text")).is_ok(),
                |e: &str| events.send(e.to_owned()).is_ok(),
            )
            .await;
        });
        // Busy, so the output after the first message is collected for an interval...
        tx.send(Out::Data(b"a".to_vec())).expect("send");
        assert_eq!(out.recv().await.as_deref(), Some("a"));
        tx.send(Out::Data(b"b".to_vec())).expect("send");
        tx.send(Out::Event("closed")).expect("send");
        tx.send(Out::Data(b"c".to_vec())).expect("send");
        let start = Instant::now();
        // ...but an event sends it at once, before the event.
        assert_eq!(out.recv().await.as_deref(), Some("b"));
        assert_eq!(out.recv().await.as_deref(), Some("closed"));
        assert_eq!(Instant::now(), start);
        assert_eq!(out.recv().await.as_deref(), Some("c"));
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
        drop(tx.0);
        assert_eq!(out.recv().await, Some(b"bye".to_vec()));
        assert_eq!(out.recv().await, None);
    }

    #[tokio::test(start_paused = true)]
    async fn tells_why_it_stopped() {
        let (tx, rx) = mpsc::unbounded_channel::<Out<&'static str>>();
        tx.send(Out::Data(b"a".to_vec())).expect("send");
        drop(tx);
        assert_eq!(
            forward_output(rx, &[], |_| true, |_| true).await,
            Ended::Drained
        );
        let (tx, rx) = mpsc::unbounded_channel::<Out<&'static str>>();
        tx.send(Out::Data(b"a".to_vec())).expect("send");
        assert_eq!(
            forward_output(rx, &[], |_| false, |_| true).await,
            Ended::UiGone
        );
        let (tx, rx) = mpsc::unbounded_channel::<Out<&'static str>>();
        tx.send(Out::Event("closed")).expect("send");
        assert_eq!(
            forward_output(rx, &[], |_| true, |_| false).await,
            Ended::UiGone
        );
    }

    #[tokio::test(start_paused = true)]
    async fn marks_fire_after_the_output_before_them() {
        let (tx, rx) = mpsc::unbounded_channel::<Out<&'static str>>();
        let sent = Arc::new(AtomicUsize::new(0));
        let counter = sent.clone();
        tokio::spawn(forward_output(
            rx,
            &[],
            move |b| {
                counter.fetch_add(b.len(), Ordering::SeqCst);
                true
            },
            |_| true,
        ));
        let (told, after) = tokio::sync::oneshot::channel();
        tx.send(Out::Data(b"abc".to_vec())).expect("send");
        tx.send(Out::Mark(told)).expect("send");
        after.await.expect("fired");
        assert_eq!(sent.load(Ordering::SeqCst), 3);
    }

    /// Whether `flow` lets its session read on now.
    async fn reads_on(flow: &flow::Flow) -> bool {
        tokio::time::timeout(Duration::from_millis(50), flow.ready())
            .await
            .is_ok()
    }

    #[tokio::test]
    async fn a_finished_block_leaves_the_terminal_under_flow_control() {
        let flow = Arc::new(flow::Flow::default());
        let ui = SessionChannel::to(|_| Ok(()));
        // A background block's forwarder that ran out of senders (its block ended).
        let block = spawn_forwarder(ui.clone(), vec![1], flow.clone(), None);
        block.send(Out::Data(b"done".to_vec())).expect("send");
        drop(block);
        tokio::time::sleep(Duration::from_millis(50)).await;
        flow.sent(flow::HIGH_WATER + 1);
        assert!(!reads_on(&flow).await);
        // The UI going is what ends the waiting.
        let gone = SessionChannel::to(|_| Err(tauri::Error::FailedToReceiveMessage));
        let terminal = spawn_forwarder(gone, vec![0], flow.clone(), None);
        terminal.send(Out::Data(b"x".to_vec())).expect("send");
        assert!(reads_on(&flow).await);
    }

    #[tokio::test(start_paused = true)]
    async fn status_changes_are_coalesced() {
        let (tx, rx) = mpsc::unbounded_channel();
        let pending = Arc::new(AtomicBool::new(false));
        let sent = Arc::new(AtomicUsize::new(0));
        let counter = sent.clone();
        let task = tokio::spawn(forward_status(rx, pending.clone(), move || {
            counter.fetch_add(1, Ordering::SeqCst);
            true
        }));
        let signal = |tx: &mpsc::UnboundedSender<()>| {
            if !pending.swap(true, Ordering::AcqRel) {
                tx.send(()).expect("send");
            }
        };
        // The first change goes out at once.
        signal(&tx);
        tokio::task::yield_now().await;
        assert_eq!(sent.load(Ordering::SeqCst), 1);
        // A burst within the interval becomes one update, sent once the interval is over.
        for _ in 0..50 {
            signal(&tx);
        }
        tokio::time::sleep(STATUS_INTERVAL / 2).await;
        assert_eq!(sent.load(Ordering::SeqCst), 1);
        tokio::time::sleep(STATUS_INTERVAL).await;
        assert_eq!(sent.load(Ordering::SeqCst), 2);
        drop(tx);
        task.await.expect("ends with its senders");
    }

    #[test]
    fn an_attaching_session_takes_the_terminal_id_over_while_it_is_free() {
        let old = "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b".to_owned();
        assert_eq!(session_id(Some(old.clone()), |_| false), old);
        // An open session has it, or it is no session id: a new one.
        let fresh = session_id(Some(old.clone()), |id| id == old);
        assert_ne!(fresh, old);
        assert!(uuid::Uuid::parse_str(&fresh).is_ok());
        assert_ne!(session_id(Some("x; rm -rf".into()), |_| false), "x; rm -rf");
        assert_ne!(session_id(None, |_| false), session_id(None, |_| false));
    }

    #[tokio::test]
    async fn closing_the_tab_while_connecting_gives_up_the_connection() {
        let (tx, rx) = mpsc::unbounded_channel();
        tx.send(Input::Close).expect("send");
        // (Connecting waits for an answer that never comes.)
        let connect = std::future::pending::<()>();
        assert!(connect_or_close(rx, connect).await.is_none());
        let (tx, rx) = mpsc::unbounded_channel::<Input>();
        drop(tx);
        assert!(
            connect_or_close(rx, std::future::pending::<()>())
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn input_while_connecting_is_kept_for_the_session() {
        let (tx, rx) = mpsc::unbounded_channel();
        let (go, connected) = tokio::sync::oneshot::channel::<u8>();
        let task = tokio::spawn(connect_or_close(rx, async { connected.await.ok() }));
        tx.send(Input::Data(b"ls".to_vec())).expect("send");
        tx.send(Input::Resize { cols: 90, rows: 30 }).expect("send");
        tokio::task::yield_now().await;
        go.send(7).expect("go");
        let (done, mut input) = task.await.expect("runs").expect("connected");
        assert_eq!(done, Some(7));
        tx.send(Input::Close).expect("send");
        assert!(matches!(input.recv().await, Some(Input::Data(d)) if d == b"ls"));
        assert!(matches!(
            input.recv().await,
            Some(Input::Resize { cols: 90, rows: 30 })
        ));
        assert!(matches!(input.recv().await, Some(Input::Close)));
    }
}
