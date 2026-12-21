// SPDX-License-Identifier: GPL-3.0-or-later
//! Background blocks: each command a shell sends to the background (`pnpm dev &`) runs in a
//! hidden shell of its own, which Termwire starts next to the terminal's shell (see
//! [`term_intel::background`]: the shell asks with a `tw` request, with the runner that restores
//! its context).
//!
//! Where the hidden shell runs is the terminal's [`Place`]: this computer, the session host
//! (for terminals that keep running when the app closes, so their background blocks do too),
//! or the same SSH connection. Each runs in a pseudo-terminal of its own, the size of the
//! terminal's. What it writes goes to the terminal's tab as raw output of its own (see
//! [`super::ipc::JOB`]; never into the terminal itself, but under the terminal's flow control), and the tab can stop it at any time: Ctrl+C written to its
//! terminal ([`Stop::Interrupt`]), or every process it started killed ([`Stop::Kill`]).
//!
//! A background block ends with its terminal, unless the terminal keeps running in the session
//! host: then its blocks keep running there too, and come back with it when it is attached to
//! again ([`reattach`]).

use super::{EventSink, SessionEvent};
use crate::error::{CmdError, CmdResult, ErrorCode};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use term_intel::background::{Background, ReadyScanner};
use tokio::sync::mpsc;

/// Where a terminal's background blocks run.
#[derive(Clone)]
pub enum Place {
    /// This computer, in a pseudo-terminal of the app's own.
    #[cfg(desktop)]
    Local,
    /// The session host the terminal runs in: known once it runs there.
    #[cfg(desktop)]
    Hosted(Arc<OnceLock<HostedParent>>),
    /// The terminal's SSH connection (a channel of its own).
    Ssh(ssh_engine::Connection),
}

impl Place {
    /// Whether they run in the session host.
    pub fn is_hosted(&self) -> bool {
        #[cfg(desktop)]
        if matches!(self, Self::Hosted(_)) {
            return true;
        }
        false
    }
}

impl std::fmt::Debug for Place {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            #[cfg(desktop)]
            Self::Local => "Local",
            #[cfg(desktop)]
            Self::Hosted(_) => "Hosted",
            Self::Ssh(_) => "Ssh",
        })
    }
}

/// A terminal that runs in the session host.
#[cfg(desktop)]
pub struct HostedParent {
    pub client: Arc<session_host::Client>,
    /// Its id there.
    pub id: session_host::SessionId,
    /// The vault it belongs to.
    pub owner: String,
}

/// How a background block is stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Stop {
    /// Ctrl+C, as if it ran in the foreground.
    Interrupt,
    /// Every process it started is killed.
    Kill,
}

/// What a background block's task is told.
#[derive(Debug)]
enum Command {
    Stop(Stop),
    Resize(u16, u16),
    /// Its terminal ended.
    End,
    /// Its terminal was left running in the session host: so is the block.
    Detach,
}

/// A running background block.
struct Job {
    terminal: String,
    tx: mpsc::UnboundedSender<Command>,
}

/// The background blocks running (app state).
#[derive(Default)]
pub struct Jobs {
    jobs: Mutex<HashMap<String, Job>>,
}

impl std::fmt::Debug for Jobs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Jobs")
            .field("running", &self.jobs.lock().len())
            .finish()
    }
}

impl Jobs {
    fn add(&self, id: &str, terminal: &str, tx: mpsc::UnboundedSender<Command>) {
        self.jobs.lock().insert(
            id.to_owned(),
            Job {
                terminal: terminal.to_owned(),
                tx,
            },
        );
    }

    fn remove(&self, id: &str) {
        self.jobs.lock().remove(id);
    }

    /// Stops background block `id` of terminal `terminal`.
    pub fn stop(&self, terminal: &str, id: &str, how: Stop) -> CmdResult<()> {
        let jobs = self.jobs.lock();
        let job = jobs
            .get(id)
            .filter(|j| j.terminal == terminal)
            .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "the background block has ended"))?;
        job.tx
            .send(Command::Stop(how))
            .map_err(|_| CmdError::new(ErrorCode::NotFound, "the background block has ended"))
    }

    /// Terminal `terminal` was resized: its background blocks are too.
    pub fn resized(&self, terminal: &str, cols: u16, rows: u16) {
        for j in self.jobs.lock().values().filter(|j| j.terminal == terminal) {
            let _ = j.tx.send(Command::Resize(cols, rows));
        }
    }

    /// Terminal `terminal` ended (`kept`: it was left running in the session host).
    pub fn terminal_ended(&self, terminal: &str, kept: bool) {
        let mut jobs = self.jobs.lock();
        jobs.retain(|_, j| {
            if j.terminal != terminal {
                return true;
            }
            let _ = j.tx.send(if kept { Command::Detach } else { Command::End });
            false
        });
    }
}

/// The smallest size of a hidden terminal (a terminal that is not shown yet may be tiny).
const MIN_COLS: u16 = 40;
const MIN_ROWS: u16 = 10;

fn size_of((cols, rows): (u16, u16)) -> (u16, u16) {
    (cols.max(MIN_COLS), rows.max(MIN_ROWS))
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// What a background block shows (see [`SessionEvent::JobStarted`]).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    pub id: String,
    /// The command as typed (without its `&`).
    pub command: String,
    /// Where it was started.
    pub cwd: Option<String>,
    /// Unix milliseconds.
    pub started_at: f64,
    /// It came back with its terminal (it ran in the session host meanwhile): its screen
    /// follows as its first output.
    pub reattached: bool,
}

/// Starts the hidden shell `bg` asks for, next to terminal `terminal` (whose events go to
/// `sink`), at its terminal's size. Returns once it runs (or could not be started).
pub async fn start(
    app: &tauri::AppHandle,
    terminal: &str,
    sink: EventSink,
    place: Place,
    size: (u16, u16),
    bg: Background,
) -> CmdResult<()> {
    use tauri::Manager as _;
    let id = uuid::Uuid::now_v7().to_string();
    let info = JobInfo {
        id: id.clone(),
        command: bg.command.clone(),
        cwd: (!bg.cwd.is_empty()).then(|| bg.cwd.clone()),
        started_at: now_ms(),
        reattached: false,
    };
    let (cols, rows) = size_of(size);
    let hidden = match place {
        #[cfg(desktop)]
        Place::Local => local::spawn(&bg, cols, rows)?,
        #[cfg(desktop)]
        Place::Hosted(parent) => {
            let parent = parent.get().ok_or_else(|| {
                CmdError::new(ErrorCode::Unsupported, "the terminal is not ready yet")
            })?;
            hosted::spawn(parent, &bg, &info, cols, rows).await?
        }
        Place::Ssh(conn) => ssh::spawn(&conn, &bg, cols, rows).await?,
    };
    let (tx, rx) = mpsc::unbounded_channel();
    let jobs = app.state::<Jobs>();
    jobs.add(&id, terminal, tx);
    let out = sink.job_started(info);
    let app = app.clone();
    let nonce = sink.nonce().to_owned();
    tauri::async_runtime::spawn(run(app, id, sink, out, nonce, hidden, rx));
    Ok(())
}

/// The background blocks of terminal `terminal` (its id in the session host: `parent`) that
/// ran in the session host while the terminal was not open: attached to again, at `size`.
#[cfg(desktop)]
pub async fn reattach(
    app: &tauri::AppHandle,
    terminal: &str,
    sink: EventSink,
    parent: &HostedParent,
    size: (u16, u16),
) {
    use tauri::Manager as _;
    let Ok(list) = parent.client.list().await else {
        return;
    };
    let (cols, rows) = size_of(size);
    let mine = parent.id.to_string();
    for found in list {
        let meta = crate::session_host::Meta::read(&found);
        let Some(job) = meta.job.filter(|j| j.parent == mine) else {
            continue;
        };
        if meta.owner != parent.owner {
            continue;
        }
        let Ok(hidden) = hosted::attach(&parent.client, &found, cols, rows).await else {
            continue;
        };
        let id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = mpsc::unbounded_channel();
        app.state::<Jobs>().add(&id, terminal, tx);
        let out = sink.job_started(JobInfo {
            id: id.clone(),
            command: job.command,
            cwd: job.cwd,
            started_at: job.started_at,
            reattached: true,
        });
        let nonce = sink.nonce().to_owned();
        tauri::async_runtime::spawn(run(app.clone(), id, sink.clone(), out, nonce, hidden, rx));
    }
}

/// What a hidden shell sends.
#[derive(Debug)]
enum Event {
    Output(Vec<u8>),
    /// It ended, with its exit status if known.
    Exited(Option<i32>),
}

/// Events of a hidden shell waiting to be handled: while its terminal's UI is behind, its
/// reading stops once these are queued.
const EVENT_QUEUE: usize = 64;

/// A hidden shell that runs.
struct Hidden {
    events: mpsc::Receiver<Event>,
    control: Control,
    /// Its output starts with the runner's ready report (a new one; not when attached to
    /// again).
    fresh: bool,
}

/// How a hidden shell is reached.
enum Control {
    #[cfg(desktop)]
    Local(local::Pty),
    #[cfg(desktop)]
    Hosted {
        client: Arc<session_host::Client>,
        id: session_host::SessionId,
    },
    Ssh(ssh::Channel),
}

impl Control {
    async fn write(&mut self, data: &[u8]) {
        match self {
            #[cfg(desktop)]
            Self::Local(p) => p.write(data),
            #[cfg(desktop)]
            Self::Hosted { client, id } => {
                let _ = client.input(*id, data).await;
            }
            Self::Ssh(c) => c.write(data).await,
        }
    }

    async fn resize(&mut self, cols: u16, rows: u16) {
        let (cols, rows) = size_of((cols, rows));
        match self {
            #[cfg(desktop)]
            Self::Local(p) => p.resize(cols, rows),
            #[cfg(desktop)]
            Self::Hosted { client, id } => {
                let _ = client.tell_resize(*id, cols, rows).await;
            }
            Self::Ssh(c) => c.resize(cols, rows).await,
        }
    }

    /// Kills it and every process it started; `pid`: the runner's, as it reported it.
    async fn kill(&mut self, pid: Option<u32>) {
        match self {
            #[cfg(desktop)]
            Self::Local(p) => p.kill(),
            #[cfg(desktop)]
            // Nothing here needs its answer.
            Self::Hosted { client, id } => {
                let _ = client.tell_kill(*id).await;
            }
            Self::Ssh(c) => c.kill(pid).await,
        }
    }

    /// Its terminal went away for good: ends it (and what it started), without waiting.
    async fn end(&mut self, pid: Option<u32>) {
        self.kill(pid).await;
    }

    /// Leaves it running in the session host.
    async fn detach(&mut self) {
        #[cfg(desktop)]
        if let Self::Hosted { client, id } = self {
            let _ = client.detach(*id).await;
        }
    }
}

/// Ctrl+C, as a terminal sends it.
const CTRL_C: &[u8] = b"\x03";

/// Runs background block `id` until it ends: its output and end go to `out` (waiting on
/// `sink`'s flow control), the stops and resizes of `commands` to it.
async fn run(
    app: tauri::AppHandle,
    id: String,
    sink: EventSink,
    out: super::JobOutput,
    nonce: String,
    hidden: Hidden,
    mut commands: mpsc::UnboundedReceiver<Command>,
) {
    use tauri::Manager as _;
    let Hidden {
        mut events,
        mut control,
        fresh,
    } = hidden;
    let mut ready = fresh.then(|| ReadyScanner::new(&nonce));
    let mut pid = None;
    let mut killed = false;
    let mut interrupted = false;
    // Shows what it wrote, without the runner's ready report.
    let shown = |ready: &mut Option<ReadyScanner>, pid: &mut Option<u32>, data: Vec<u8>| {
        let data = match ready.as_mut() {
            Some(r) => {
                let shown = r.push(&data);
                if let Some(p) = r.ready() {
                    *pid = Some(p).filter(|p| *p > 1);
                    *ready = None;
                }
                shown
            }
            None => data,
        };
        out.output(data);
    };
    /// How the loop ended.
    enum Leave {
        Exited(Option<i32>),
        Detach,
        End,
    }
    let end = loop {
        tokio::select! {
            // Not while the terminal's UI is behind (see `flow`): the hidden shell waits.
            ev = async { sink.writable().await; events.recv().await } => match ev {
                Some(Event::Output(data)) => shown(&mut ready, &mut pid, data),
                Some(Event::Exited(code)) => {
                    // What it wrote last and is queued already.
                    while let Ok(Event::Output(data)) = events.try_recv() {
                        shown(&mut ready, &mut pid, data);
                    }
                    break Leave::Exited(code);
                }
                None => break Leave::Exited(None),
            },
            cmd = commands.recv() => match cmd {
                Some(Command::Stop(Stop::Interrupt)) => {
                    interrupted = true;
                    control.write(CTRL_C).await;
                }
                Some(Command::Stop(Stop::Kill)) => {
                    killed = true;
                    control.kill(pid).await;
                }
                Some(Command::Resize(cols, rows)) => control.resize(cols, rows).await,
                Some(Command::Detach) => break Leave::Detach,
                Some(Command::End) | None => break Leave::End,
            },
        }
    };
    // Its events are not taken from here: what reads them ends (and a session host's hold
    // on them with it, see `session_host::client::Events`).
    drop(events);
    let code = match end {
        Leave::Exited(code) => code,
        Leave::Detach => {
            control.detach().await;
            app.state::<Jobs>().remove(&id);
            return;
        }
        Leave::End => {
            control.end(pid).await;
            app.state::<Jobs>().remove(&id);
            return;
        }
    };
    app.state::<Jobs>().remove(&id);
    // After what it wrote last.
    out.event(SessionEvent::JobEnded {
        id,
        code,
        stopped: killed || interrupted,
    });
}

/// Hidden shells on this computer.
#[cfg(desktop)]
mod local {
    use super::{Control, EVENT_QUEUE, Event, Hidden};
    use crate::error::{CmdError, CmdResult};
    use crate::sessions::local::PtyWriter;
    use parking_lot::Mutex;
    use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
    use std::sync::Arc;
    use std::time::Duration;
    use term_intel::background::Background;
    use tokio::sync::mpsc;

    /// A hidden shell's pseudo-terminal.
    pub struct Pty {
        /// Closed once the shell exited (see [`spawn`]).
        master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
        writer: PtyWriter,
        pid: Option<u32>,
        killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
    }

    impl Pty {
        /// Queues `data` for the shell: never waits for it to read.
        pub fn write(&self, data: &[u8]) {
            self.writer.write(data.to_vec());
        }

        pub fn resize(&self, cols: u16, rows: u16) {
            if let Some(master) = self.master.lock().as_ref() {
                let _ = master.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }

        pub fn kill(&mut self) {
            if let Some(pid) = self.pid {
                proc_tree::kill_tree(pid);
            }
            let _ = self.killer.kill();
        }
    }

    /// ConPTY asks where the cursor is first, and waits for the answer.
    const CURSOR_QUERY: &[u8] = b"\x1b[6n";

    /// How long the end of a hidden shell waits for the rest of its output (a program it
    /// started may keep the terminal open).
    const READER_GRACE: Duration = Duration::from_secs(3);

    pub fn spawn(bg: &Background, cols: u16, rows: u16) -> CmdResult<Hidden> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| CmdError::internal(format!("could not open a pseudo terminal: {e}")))?;
        let argv = bg.argv();
        let mut cmd = CommandBuilder::new(&argv[0]);
        cmd.args(&argv[1..]);
        // As for the terminal's own shell; the runner sets the rest of the shell's environment.
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "termwire");
        if std::path::Path::new(&bg.cwd).is_dir() {
            cmd.cwd(&bg.cwd);
        } else if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            CmdError::internal(format!("could not start the shell {}: {e}", bg.program))
        })?;
        drop(pair.slave);
        let pid = child.process_id();
        let killer = child.clone_killer();
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| CmdError::internal(e.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| CmdError::internal(e.to_string()))?;
        let (writer, _) = PtyWriter::spawn(writer);
        let master = Arc::new(Mutex::new(Some(pair.master)));
        let (tx, events) = mpsc::channel(EVENT_QUEUE);
        let out = tx.clone();
        let answer = writer.clone();
        let (reader_done, reader_ended) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            let mut first = cfg!(windows);
            loop {
                match std::io::Read::read(&mut reader, &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut data = &buf[..n];
                        // ConPTY's query is answered at once (before anything else is written).
                        if std::mem::take(&mut first)
                            && let Some(rest) = data.strip_prefix(CURSOR_QUERY)
                        {
                            answer.write(b"\x1b[1;1R".to_vec());
                            data = rest;
                        }
                        // Waits while its terminal's UI is behind (see `run`).
                        if out.blocking_send(Event::Output(data.to_vec())).is_err() {
                            break;
                        }
                    }
                }
            }
            drop(answer);
            let _ = reader_done.send(());
        });
        let closing = Arc::clone(&master);
        std::thread::spawn(move || {
            let code = child
                .wait()
                .ok()
                .map(|s| i32::try_from(s.exit_code()).unwrap_or(i32::MAX));
            // Its end follows the rest of its output: closing the terminal ends the output
            // the reader sees (ConPTY keeps it open until then), unless something it started
            // keeps the terminal open.
            let master = closing.lock().take();
            drop(master);
            if reader_ended.recv_timeout(READER_GRACE).is_err() {
                log::info!("a background block's output did not end: it ends without the rest");
            }
            let _ = tx.blocking_send(Event::Exited(code));
        });
        Ok(Hidden {
            events,
            control: Control::Local(Pty {
                master,
                writer,
                pid,
                killer,
            }),
            fresh: true,
        })
    }
}

/// Hidden shells in the session host.
#[cfg(desktop)]
mod hosted {
    use super::{Control, Event, Hidden, HostedParent, JobInfo};
    use crate::error::{CmdError, CmdResult};
    use crate::session_host::{JobMeta, Meta};
    use session_host::client::Events;
    use session_host::{Client, CreateSpec, HostEvent, SessionInfo};
    use std::sync::Arc;
    use term_intel::background::Background;
    use tokio::sync::mpsc;

    /// The environment the hidden shell starts with: the app's, as for the terminal's own
    /// shell (the runner sets the shell's).
    fn env() -> Vec<(String, String)> {
        let mut env: Vec<(String, String)> = std::env::vars()
            .filter(|(k, _)| !matches!(k.as_str(), "TERM" | "COLORTERM" | "TERM_PROGRAM"))
            .collect();
        env.push(("TERM".into(), "xterm-256color".into()));
        env.push(("COLORTERM".into(), "truecolor".into()));
        env.push(("TERM_PROGRAM".into(), "termwire".into()));
        env
    }

    fn wire(client: Arc<Client>, info: &SessionInfo, events: Events, fresh: bool) -> Hidden {
        let (tx, rx) = mpsc::channel(super::EVENT_QUEUE);
        let mut events = events;
        tokio::spawn(async move {
            while let Some(ev) = events.recv().await {
                let stop = match ev {
                    HostEvent::Output(d) => tx.send(Event::Output(d)).await.is_err(),
                    HostEvent::Exited(code) => {
                        let _ = tx
                            .send(Event::Exited(
                                code.map(|c| i32::try_from(c).unwrap_or(i32::MAX)),
                            ))
                            .await;
                        true
                    }
                    HostEvent::Resume(_) => false,
                    // Taken over elsewhere, or the host went away: it ends here.
                    HostEvent::Detached | HostEvent::Lost => {
                        let _ = tx.send(Event::Exited(None)).await;
                        true
                    }
                };
                if stop {
                    break;
                }
            }
        });
        Hidden {
            events: rx,
            control: Control::Hosted {
                client,
                id: info.id,
            },
            fresh,
        }
    }

    pub async fn spawn(
        parent: &HostedParent,
        bg: &Background,
        job: &JobInfo,
        cols: u16,
        rows: u16,
    ) -> CmdResult<Hidden> {
        let argv = bg.argv();
        let meta = Meta {
            owner: parent.owner.clone(),
            label: job.command.clone(),
            job: Some(JobMeta {
                parent: parent.id.to_string(),
                command: job.command.clone(),
                cwd: job.cwd.clone(),
                started_at: job.started_at,
            }),
            ..Meta::default()
        };
        let spec = CreateSpec {
            program: argv[0].clone(),
            args: argv[1..].to_vec(),
            env: env(),
            cwd: std::path::Path::new(&bg.cwd)
                .is_dir()
                .then(|| bg.cwd.clone()),
            cols,
            rows,
            // Its output is not the terminal's: no command lines are taken from it.
            nonce: String::new(),
            resume_token: None,
            meta: serde_json::to_string(&meta).unwrap_or_default(),
        };
        spec.check().map_err(CmdError::invalid)?;
        let (info, events) = parent
            .client
            .create(spec)
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?;
        Ok(wire(parent.client.clone(), &info, events, true))
    }

    pub async fn attach(
        client: &Arc<Client>,
        found: &SessionInfo,
        cols: u16,
        rows: u16,
    ) -> CmdResult<Hidden> {
        let (info, events) = client
            .attach(found.id, cols, rows)
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?;
        Ok(wire(client.clone(), &info, events, false))
    }
}

/// Hidden shells over the terminal's SSH connection.
mod ssh {
    use super::{Control, Event, Hidden};
    use crate::error::{CmdError, CmdResult};
    use crate::sessions::backlog::Backlog;
    use ssh_engine::{ShellEvent, ShellHandle, ShellRequest};
    use term_intel::background::Background;
    use tokio::sync::mpsc;

    /// A hidden shell's channel.
    pub struct Channel {
        conn: ssh_engine::Connection,
        handle: ShellHandle,
        windows: bool,
    }

    impl Channel {
        pub async fn write(&self, data: &[u8]) {
            let _ = self.handle.write(data).await;
        }

        pub async fn resize(&self, cols: u16, rows: u16) {
            let _ = self.handle.resize(u32::from(cols), u32::from(rows)).await;
        }

        /// Kills the runner's session there (`pid`: the runner, as it reported itself), then
        /// closes the channel (which hangs up what is left).
        pub async fn kill(&self, pid: Option<u32>) {
            if let Some(pid) = pid {
                let cmd = kill_command(pid, self.windows);
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(10), self.conn.exec(&cmd))
                        .await;
            }
            let _ = self.handle.close().await;
        }
    }

    /// What kills process `pid` with every process it started, on a server (`windows`: a
    /// Windows server, else a Unix one). On Unix, the runner's session (the hidden terminal's)
    /// and its process group; written for `sh`, whatever the login shell is.
    pub fn kill_command(pid: u32, windows: bool) -> String {
        if windows {
            return format!("taskkill /T /F /PID {pid}");
        }
        let script = format!(
            "p={pid}; s=$(ps -o sid= -p $p 2>/dev/null | tr -d \" \"); \
             g=$(ps -o pgid= -p $p 2>/dev/null | tr -d \" \"); \
             [ -n \"$s\" ] && pkill -KILL -s \"$s\" 2>/dev/null; \
             [ -n \"$g\" ] && kill -KILL -- -\"$g\" 2>/dev/null; \
             kill -KILL $p 2>/dev/null; true"
        );
        format!("sh -c '{script}'")
    }

    /// `argv` as a command line for the server's login shell (`windows`: a Windows server,
    /// whose shell may be cmd or PowerShell: Windows PowerShell starts it from an encoded
    /// command, which both run alike).
    pub fn command_line(argv: &[String], windows: bool) -> CmdResult<String> {
        if windows {
            let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
            let mut script = format!("& {}", quote(&argv[0]));
            for a in &argv[1..] {
                script.push(' ');
                script.push_str(&quote(a));
            }
            script.push_str("; exit $LASTEXITCODE");
            let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let encoded = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, utf16);
            return Ok(format!(
                "powershell -NoLogo -NoProfile -NonInteractive -EncodedCommand {encoded}"
            ));
        }
        // Single quotes mean the same in sh, bash, zsh, fish and csh unless the text holds a
        // quote or a backslash (fish reads `\\` and `\'` there).
        let mut out = Vec::with_capacity(argv.len());
        for a in argv {
            if a.contains(['\'', '\\']) || a.chars().any(char::is_control) {
                return Err(CmdError::invalid(
                    "the shell's path or folder holds a quote or a backslash",
                ));
            }
            out.push(format!("'{a}'"));
        }
        Ok(out.join(" "))
    }

    pub async fn spawn(
        conn: &ssh_engine::Connection,
        bg: &Background,
        cols: u16,
        rows: u16,
    ) -> CmdResult<Hidden> {
        let windows = bg.on_windows();
        let command = command_line(&bg.argv(), windows)?;
        let (handle, mut shell_events) = conn
            .open_shell(ShellRequest {
                cols: u32::from(cols),
                rows: u32::from(rows),
                command: Some(command),
                ..ShellRequest::default()
            })
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?;
        let (tx, events) = mpsc::channel(super::EVENT_QUEUE);
        tokio::spawn(async move {
            // Read on while the terminal's UI is behind: the connection must not wait for
            // it (see `backlog`).
            let mut backlog = Backlog::default();
            let mut code = None;
            let mut ended = false;
            while !ended || !backlog.is_empty() {
                tokio::select! {
                    ev = shell_events.recv(), if !ended => match ev {
                        Some(ShellEvent::Data(d) | ShellEvent::ExtendedData { data: d, .. }) => {
                            backlog.push(d, drop);
                        }
                        Some(ShellEvent::ExitStatus(c)) => {
                            code = Some(i32::try_from(c).unwrap_or(i32::MAX));
                        }
                        Some(ShellEvent::Closed) | None => ended = true,
                        Some(_) => {}
                    },
                    permit = tx.reserve(), if !backlog.is_empty() => match permit {
                        Ok(permit) => {
                            if let Some(d) = backlog.pop() {
                                permit.send(Event::Output(d));
                            }
                        }
                        Err(_) => return,
                    },
                }
            }
            let _ = tx.send(Event::Exited(code)).await;
        });
        Ok(Hidden {
            events,
            control: Control::Ssh(Channel {
                conn: conn.clone(),
                handle,
                windows,
            }),
            fresh: true,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn argv(a: &[&str]) -> Vec<String> {
            a.iter().map(|s| (*s).to_owned()).collect()
        }

        #[test]
        fn quotes_for_any_login_shell() {
            assert_eq!(
                command_line(
                    &argv(&["/bin/bash", "--norc", "/tmp/termwire-bg-x1/r"]),
                    false
                )
                .ok()
                .as_deref(),
                Some("'/bin/bash' '--norc' '/tmp/termwire-bg-x1/r'")
            );
            assert!(command_line(&argv(&["/opt/it's/bash"]), false).is_err());
            assert!(command_line(&argv(&["/opt/a\\b"]), false).is_err());
            let w = command_line(
                &argv(&[
                    r"C:\Program Files\PowerShell\7\pwsh.exe",
                    "-File",
                    r"C:\t\r.ps1",
                ]),
                true,
            )
            .unwrap_or_default();
            let encoded = w.rsplit(' ').next().unwrap_or_default();
            let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded)
                .unwrap_or_default();
            let units: Vec<u16> = bytes
                .chunks(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            assert_eq!(
                String::from_utf16_lossy(&units),
                r"& 'C:\Program Files\PowerShell\7\pwsh.exe' '-File' 'C:\t\r.ps1'; exit $LASTEXITCODE"
            );
        }

        #[test]
        fn kills_the_runner_s_session() {
            assert_eq!(kill_command(42, true), "taskkill /T /F /PID 42");
            let unix = kill_command(42, false);
            assert!(unix.starts_with("sh -c '") && unix.ends_with('\''));
            assert_eq!(unix.matches('\'').count(), 2);
            assert!(unix.contains("p=42;"));
        }
    }
}

#[cfg(all(test, unix, desktop))]
mod tests {
    use super::*;
    use std::time::Duration;

    /// A runner as a shell writes one (here: reports itself, prints, and leaves a program in
    /// the background and one in the foreground running).
    fn runner(dir: &std::path::Path, nonce: &str) -> Background {
        let folder = dir.join(format!("termwire-bg-test{:06}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap_or_else(|e| panic!("{e}"));
        let runner = folder.join("r");
        std::fs::write(
            &runner,
            format!(
                "printf '\\033]633;P;BgReady={nonce};%s\\007' $$\necho hello; sleep 3001 & sleep 3002\n"
            ),
        )
        .unwrap_or_else(|e| panic!("{e}"));
        Background::parse(&[
            "bash".into(),
            "bash".into(),
            runner.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            "sleepy".into(),
        ])
        .unwrap_or_else(|e| panic!("{e}"))
    }

    #[tokio::test]
    async fn a_local_hidden_shell_reports_itself_and_is_killed_with_its_programs() {
        let dir = std::env::temp_dir().join(format!("termwire-jobs-test-{}", std::process::id()));
        let nonce = uuid::Uuid::now_v7().simple().to_string();
        let bg = runner(&dir, &nonce);
        let Hidden {
            mut events,
            mut control,
            fresh,
        } = local::spawn(&bg, 80, 24).unwrap_or_else(|e| panic!("{}", e.message));
        assert!(fresh);
        let mut scanner = ReadyScanner::new(&nonce);
        let mut out = Vec::new();
        let got = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(ev) = events.recv().await {
                if let Event::Output(d) = ev {
                    out.extend(scanner.push(&d));
                    if String::from_utf8_lossy(&out).contains("hello") {
                        return true;
                    }
                }
            }
            false
        })
        .await;
        assert_eq!(got, Ok(true), "{}", String::from_utf8_lossy(&out));
        let pid = scanner.ready();
        assert!(pid.is_some_and(|p| p > 1));
        // The report is not output.
        assert!(!String::from_utf8_lossy(&out).contains("BgReady"));
        tokio::time::sleep(Duration::from_millis(300)).await;
        let tree = pid.map(proc_tree::tree).unwrap_or_default();
        assert!(tree.len() >= 3, "{tree:?}");
        control.kill(pid).await;
        let ended = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(ev) = events.recv().await {
                if matches!(ev, Event::Exited(_)) {
                    return true;
                }
            }
            false
        })
        .await;
        assert_eq!(ended, Ok(true));
        // Every program it started is gone (none was left as a zombie of this process).
        let end = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            let left: Vec<u32> = proc_tree::snapshot()
                .unwrap_or_default()
                .into_iter()
                .filter(|p| tree.contains(&p.pid))
                .filter(|p| {
                    std::fs::read_to_string(format!("/proc/{}/stat", p.pid))
                        .is_ok_and(|s| !s.contains(") Z "))
                })
                .map(|p| p.pid)
                .collect();
            if left.is_empty() {
                break;
            }
            assert!(std::time::Instant::now() < end, "still running: {left:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(all(test, unix))]
mod local_tests {
    use super::{Event, local};
    use term_intel::background::Background;
    use term_intel::scripts::Shell;

    #[tokio::test]
    async fn a_hidden_shell_ends_after_all_its_output() {
        let dir = tempfile::tempdir().expect("dir");
        let runner = dir.path().join("r");
        std::fs::write(&runner, "seq 1 20000\nexit 3\n").expect("runner");
        let bg = Background {
            shell: Shell::Bash,
            program: "/bin/bash".into(),
            runner: runner.display().to_string(),
            cwd: dir.path().display().to_string(),
            command: "seq".into(),
        };
        let mut hidden = local::spawn(&bg, 80, 24).expect("spawn");
        let mut out = Vec::new();
        let code = loop {
            match hidden.events.recv().await.expect("event") {
                Event::Output(d) => out.extend_from_slice(&d),
                Event::Exited(code) => break code,
            }
        };
        assert_eq!(code, Some(3));
        let text = String::from_utf8_lossy(&out);
        assert!(
            text.contains("\n19999\r\n20000\r\n"),
            "the last output is missing"
        );
    }
}
