// SPDX-License-Identifier: GPL-3.0-or-later
//! The session host: runs local terminal sessions in pseudo terminals and serves them to the
//! app over a local socket or pipe, so they keep running while the app is closed.
//!
//! Each session has a reader thread (output → its [`Screen`] and the attached connection), a
//! writer thread (input → the program) and a thread that waits for the program to end. A
//! connection attaches to a session to get its output; output for it is queued per session
//! and sent by one task per attachment, in order. When a connection falls behind by
//! [`HIGH_WATER`] bytes, the reader stops reading (so the program waits, as with a slow
//! terminal); once the connection has taken nothing for [`STALL`], it is detached and the
//! session goes on without it. A client may also hold a session's output back while its
//! terminal is behind ([`Op::Hold`]): its queue then fills and the program waits the same way,
//! for as long as the hold lasts, while the connection carries the other sessions on.
//!
//! The host exits on its own once it has had no session for a while (see [`HostConfig`]).

use crate::proto::{
    self, CreateSpec, ErrorKind, Event, EventBody, Message, Op, Refused, RefusedReason, Reply,
    ReplyBody, Request, SessionId, SessionInfo, Welcome,
};
use crate::screen::Screen;
use parking_lot::{Condvar, Mutex};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::io::{self, Read as _, Write as _};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Notify, mpsc};

/// Queued output (per attached session) above which the reader waits for the connection.
pub const HIGH_WATER: usize = 4 * 1024 * 1024;
/// How long the reader waits for a connection that takes nothing before detaching it (a slow
/// one that keeps taking output, such as a terminal app parsing a flood, is waited for).
pub const STALL: Duration = Duration::from_secs(20);
/// How long a connection has to say hello.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// How long writing one message to a connection may take before it is dropped.
const WRITE_TIMEOUT: Duration = Duration::from_secs(20);
/// Connections served at once.
const MAX_CONNECTIONS: usize = 32;
/// Messages waiting to be written to one connection.
const CONNECTION_QUEUE: usize = 128;
/// Input waiting to be written to one session (pieces); more is dropped.
const INPUT_QUEUE: usize = 1024;
/// How long the end of a session waits for the rest of its output.
const OUTPUT_GRACE: Duration = Duration::from_secs(2);
/// How often registered programs that ended without saying so are looked for.
const RESUME_PRUNE: Duration = Duration::from_secs(3);

/// What the host needs from the app that runs it.
pub struct HostConfig {
    /// The build of this host (the app's version), told to clients.
    pub build: String,
    /// The access token clients must present (read at each connection, so a token replaced on
    /// disk takes effect); `None` refuses everyone.
    pub token: Box<dyn Fn() -> Option<String> + Send + Sync>,
    /// Whether a process still runs (program resume).
    pub is_running: fn(u32) -> bool,
    /// Whether the first process is an ancestor of the second (program resume).
    pub is_ancestor: fn(u32, u32) -> bool,
    /// The host exits after this long without sessions and connections…
    pub idle_exit: Duration,
    /// …and after this long without sessions, connected or not.
    pub empty_exit: Duration,
}

impl std::fmt::Debug for HostConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostConfig")
            .field("build", &self.build)
            .finish_non_exhaustive()
    }
}

/// Where connections come from (a Unix socket or a named pipe, with its checks of who
/// connects done by the implementation).
pub trait Listener: Send {
    type Stream: AsyncRead + AsyncWrite + Unpin + Send + 'static;
    fn accept(&mut self) -> impl Future<Output = io::Result<Self::Stream>> + Send;
}

/// Serves connections from `listener` until the host has been idle as `config` says.
pub async fn serve<L: Listener>(mut listener: L, config: HostConfig) -> io::Result<()> {
    let host = Arc::new(Host::new(config));
    tokio::spawn(prune_resumes(Arc::downgrade(&host)));
    let idle = host.clone();
    let idle = idle.wait_idle();
    tokio::pin!(idle);
    loop {
        tokio::select! {
            () = &mut idle => break,
            accepted = listener.accept() => match accepted {
                Ok(stream) => {
                    if host.connections.load(Ordering::SeqCst) as usize >= MAX_CONNECTIONS {
                        refuse_busy(stream);
                        continue;
                    }
                    tokio::spawn(handle(host.clone(), stream));
                }
                Err(e) => {
                    log::warn!("could not accept a connection: {e}");
                    // Out of descriptors, or similar: not in a tight loop.
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            },
        }
    }
    log::info!("no sessions left: the session host exits");
    Ok(())
}

fn refuse_busy<S: AsyncWrite + Unpin + Send + 'static>(mut stream: S) {
    tokio::spawn(async move {
        let msg = Message::Refused(Refused {
            reason: RefusedReason::Busy,
            min: proto::MIN_PROTOCOL_VERSION,
            max: proto::PROTOCOL_VERSION,
        });
        let _ = tokio::time::timeout(HELLO_TIMEOUT, proto::write_message(&mut stream, &msg)).await;
    });
}

/// One item of an attached session's output queue.
enum Item {
    Output(Vec<u8>),
    Event(EventBody),
}

/// A connection attached to a session.
struct Attachment {
    conn: u64,
    /// Tells this attachment from a later one of the same connection.
    generation: u64,
    tx: mpsc::Sender<Message>,
    queue: VecDeque<Item>,
    bytes: usize,
    notify: Arc<Notify>,
    /// Messages its pump has sent so far (see [`STALL`]).
    sent: u64,
    /// The request that made it (see [`Op::Hold`]).
    req: u32,
    /// The client holds its output back (see [`Op::Hold`]).
    held: bool,
}

impl Attachment {
    fn push(&mut self, item: Item) {
        if let Item::Output(d) = &item {
            self.bytes += d.len();
        }
        self.queue.push_back(item);
        self.notify.notify_one();
    }

    /// Ends the attachment: its pump sees it gone and stops.
    fn end(self) {
        self.notify.notify_one();
    }
}

struct State {
    screen: Screen,
    attached: Option<Attachment>,
    next_generation: u64,
    /// The reader saw the end of the output.
    output_ended: bool,
}

struct Session {
    id: SessionId,
    pid: Option<u32>,
    started_at: u64,
    nonce: String,
    meta: String,
    state: Mutex<State>,
    /// Signalled when an attachment's queue shrinks or goes, and when the output ends.
    wake: Condvar,
    input: mpsc::Sender<Vec<u8>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    is_ancestor: fn(u32, u32) -> bool,
}

impl Session {
    fn info(&self, st: &State) -> SessionInfo {
        let (cols, rows) = st.screen.size();
        SessionInfo {
            id: self.id,
            pid: self.pid,
            started_at: self.started_at,
            cols,
            rows,
            title: st.screen.title().map(str::to_owned),
            cwd: st.screen.cwd().map(str::to_owned),
            running: st.screen.running().map(str::to_owned),
            attached: st.attached.is_some(),
            full_screen: st.screen.full_screen(),
            nonce: self.nonce.clone(),
            meta: self.meta.clone(),
            screen: 0,
        }
    }

    fn resize_pty(&self, cols: u16, rows: u16) {
        if let Some(m) = self.master.lock().as_ref() {
            let _ = m.resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            });
        }
    }

    /// Takes the session away from its connection, telling the connection.
    fn detach_locked(&self, st: &mut State) {
        if let Some(a) = st.attached.take() {
            let tx = a.tx.clone();
            a.end();
            let event = Message::Event(Event {
                id: self.id,
                body: EventBody::Detached,
            });
            // Not awaited: the reader thread may be the caller.
            if tx.try_send(event.clone()).is_err() {
                std::thread::spawn(move || {
                    let _ = tx.blocking_send(event);
                });
            }
            self.wake.notify_all();
        }
    }
}

struct Host {
    config: HostConfig,
    sessions: Mutex<HashMap<SessionId, Arc<Session>>>,
    connections: AtomicU64,
    next_conn: AtomicU64,
    /// When the host last had no session (and no connection): see [`Host::wait_idle`].
    idle: Mutex<IdleSince>,
    changed: Notify,
}

#[derive(Clone, Copy)]
struct IdleSince {
    empty: Option<Instant>,
    alone: Option<Instant>,
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

impl Host {
    fn new(config: HostConfig) -> Self {
        let now = Instant::now();
        Self {
            config,
            sessions: Mutex::default(),
            connections: AtomicU64::new(0),
            next_conn: AtomicU64::new(1),
            idle: Mutex::new(IdleSince {
                empty: Some(now),
                alone: Some(now),
            }),
            changed: Notify::new(),
        }
    }

    /// Updates when the host became idle after sessions or connections changed.
    fn recount(&self) {
        let sessions = self.sessions.lock().len();
        let conns = self.connections.load(Ordering::SeqCst);
        let now = Instant::now();
        let mut idle = self.idle.lock();
        if sessions > 0 {
            *idle = IdleSince {
                empty: None,
                alone: None,
            };
        } else {
            idle.empty.get_or_insert(now);
            if conns == 0 {
                idle.alone.get_or_insert(now);
            } else {
                idle.alone = None;
            }
        }
        drop(idle);
        self.changed.notify_waiters();
    }

    /// Returns once the host has been without sessions and connections for
    /// [`HostConfig::idle_exit`], or without sessions for [`HostConfig::empty_exit`].
    async fn wait_idle(self: Arc<Self>) {
        loop {
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let idle = *self.idle.lock();
            let deadline = [
                idle.alone.map(|t| t + self.config.idle_exit),
                idle.empty.map(|t| t + self.config.empty_exit),
            ]
            .into_iter()
            .flatten()
            .min();
            match deadline {
                None => notified.await,
                Some(at) if at <= Instant::now() => return,
                Some(at) => {
                    tokio::select! {
                        () = tokio::time::sleep_until(at.into()) => {}
                        () = notified => {}
                    }
                }
            }
        }
    }

    fn get(&self, id: SessionId) -> Option<Arc<Session>> {
        self.sessions.lock().get(&id).cloned()
    }

    fn list(&self) -> Vec<SessionInfo> {
        let sessions: Vec<_> = self.sessions.lock().values().cloned().collect();
        let mut out: Vec<_> = sessions.iter().map(|s| s.info(&s.state.lock())).collect();
        out.sort_by_key(|i| i.started_at);
        out
    }

    /// Detaches every session from connection `conn` (it closed).
    fn connection_closed(&self, conn: u64) {
        let sessions: Vec<_> = self.sessions.lock().values().cloned().collect();
        for s in sessions {
            let mut st = s.state.lock();
            if st.attached.as_ref().is_some_and(|a| a.conn == conn) {
                if let Some(a) = st.attached.take() {
                    a.end();
                }
                s.wake.notify_all();
            }
        }
    }
}

/// Reads one message within `limit`.
async fn read_within<R: AsyncRead + Unpin>(r: &mut R, limit: Duration) -> Option<Message> {
    tokio::time::timeout(limit, proto::read_message(r))
        .await
        .ok()?
        .ok()?
}

async fn handle<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(host: Arc<Host>, stream: S) {
    let (mut r, mut w) = tokio::io::split(stream);
    let Some(Message::Hello(hello)) = read_within(&mut r, HELLO_TIMEOUT).await else {
        return;
    };
    let refuse = |reason| {
        Message::Refused(Refused {
            reason,
            min: proto::MIN_PROTOCOL_VERSION,
            max: proto::PROTOCOL_VERSION,
        })
    };
    let expected = (host.config.token)();
    if !expected.is_some_and(|t| proto::token_eq(&t, &hello.token)) {
        log::warn!("refused a connection with a wrong token");
        let _ = proto::write_message(&mut w, &refuse(RefusedReason::Token)).await;
        return;
    }
    let Some(version) = proto::negotiate(hello.min, hello.max) else {
        log::info!(
            "refused {} (protocol {}..={})",
            hello.client,
            hello.min,
            hello.max
        );
        let _ = proto::write_message(&mut w, &refuse(RefusedReason::Version)).await;
        return;
    };
    let welcome = Message::Welcome(Welcome {
        version,
        build: host.config.build.clone(),
        pid: std::process::id(),
    });
    if proto::write_message(&mut w, &welcome).await.is_err() {
        return;
    }
    let conn = host.next_conn.fetch_add(1, Ordering::SeqCst);
    host.connections.fetch_add(1, Ordering::SeqCst);
    host.recount();
    let (tx, mut rx) = mpsc::channel::<Message>(CONNECTION_QUEUE);
    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            match tokio::time::timeout(WRITE_TIMEOUT, proto::write_message(&mut w, &msg)).await {
                Ok(Ok(())) => {}
                _ => break,
            }
        }
    });
    loop {
        let msg = tokio::select! {
            m = proto::read_message(&mut r) => m,
            // The writer gave up on the connection.
            () = tx.closed() => break,
        };
        match msg {
            Ok(Some(Message::Request(req))) => request(&host, conn, &tx, req).await,
            Ok(Some(Message::Input { id, data })) => input(&host, conn, id, data),
            Ok(None) => break,
            Ok(Some(_)) => {
                // Not its content: it may carry terminal data.
                log::warn!("unexpected message from a client");
                break;
            }
            Err(e) => {
                log::info!("a connection ended: {e}");
                break;
            }
        }
    }
    host.connection_closed(conn);
    drop(tx);
    let _ = writer.await;
    host.connections.fetch_sub(1, Ordering::SeqCst);
    host.recount();
}

fn input(host: &Host, conn: u64, id: SessionId, data: Vec<u8>) {
    let Some(s) = host.get(id) else { return };
    // Only the attached connection types into a session.
    let attached = s
        .state
        .lock()
        .attached
        .as_ref()
        .is_some_and(|a| a.conn == conn);
    if !attached {
        return;
    }
    if s.input.try_send(data).is_err() {
        log::warn!("input to a session that does not read it was dropped");
    }
}

fn error(kind: ErrorKind, message: impl Into<String>) -> ReplyBody {
    ReplyBody::Error {
        kind,
        message: message.into(),
    }
}

fn not_found() -> ReplyBody {
    error(ErrorKind::NotFound, "the session has ended")
}

async fn request(host: &Arc<Host>, conn: u64, tx: &mpsc::Sender<Message>, req: Request) {
    let reply = |body| Message::Reply(Reply { req: req.req, body });
    match req.op {
        Op::Create { spec } => {
            if let Err(e) = spec.check() {
                let _ = tx.send(reply(error(ErrorKind::Invalid, e))).await;
                return;
            }
            if host.sessions.lock().len() >= proto::MAX_SESSIONS {
                let _ = tx
                    .send(reply(error(ErrorKind::Full, "too many sessions")))
                    .await;
                return;
            }
            let spawned = {
                let host = host.clone();
                tokio::task::spawn_blocking(move || start(&host, spec)).await
            };
            let session = match spawned {
                Ok(Ok(s)) => s,
                Ok(Err(e)) => {
                    let _ = tx
                        .send(reply(error(ErrorKind::Failed, e.to_string())))
                        .await;
                    return;
                }
                Err(e) => {
                    let _ = tx
                        .send(reply(error(ErrorKind::Failed, e.to_string())))
                        .await;
                    return;
                }
            };
            let (info, generation, notify) = attach(&session, conn, req.req, tx, None);
            let _ = tx.send(reply(ReplyBody::Created { info })).await;
            tokio::spawn(pump(session, generation, notify, tx.clone()));
        }
        Op::Attach { id, cols, rows } => {
            let Some(s) = host.get(id) else {
                let _ = tx.send(reply(not_found())).await;
                return;
            };
            if !proto::valid_size(cols, rows) {
                let _ = tx
                    .send(reply(error(ErrorKind::Invalid, "invalid terminal size")))
                    .await;
                return;
            }
            let (info, generation, notify) = attach(&s, conn, req.req, tx, Some((cols, rows)));
            let full_screen = info.full_screen;
            let _ = tx.send(reply(ReplyBody::Attached { info })).await;
            tokio::spawn(pump(s.clone(), generation, notify, tx.clone()));
            // A full-screen program draws itself again when its size changes: it may hold
            // state (a scroll region, its own idea of the screen) the snapshot does not.
            if full_screen && cfg!(unix) {
                let s2 = s.clone();
                tokio::task::spawn_blocking(move || {
                    let bump = if rows > 1 { rows - 1 } else { rows + 1 };
                    s2.resize_pty(cols, bump);
                    std::thread::sleep(Duration::from_millis(30));
                    s2.resize_pty(cols, rows);
                });
            }
        }
        Op::Detach { id } => {
            if let Some(s) = host.get(id) {
                let mut st = s.state.lock();
                if st.attached.as_ref().is_some_and(|a| a.conn == conn) {
                    if let Some(a) = st.attached.take() {
                        a.end();
                    }
                    s.wake.notify_all();
                }
            }
            let _ = tx.send(reply(ReplyBody::Done)).await;
        }
        Op::Close { id } => {
            let body = match host.get(id) {
                Some(s) => {
                    release(&s);
                    let _ = s.killer.lock().kill();
                    ReplyBody::Done
                }
                None => not_found(),
            };
            let _ = tx.send(reply(body)).await;
        }
        Op::Kill { id } => {
            let body = match host.get(id) {
                Some(s) => {
                    release(&s);
                    if let Some(pid) = s.pid {
                        let _ =
                            tokio::task::spawn_blocking(move || proc_tree::kill_tree(pid)).await;
                    }
                    let _ = s.killer.lock().kill();
                    ReplyBody::Done
                }
                None => not_found(),
            };
            let _ = tx.send(reply(body)).await;
        }
        Op::Resize { id, cols, rows } => {
            let body = match host.get(id) {
                Some(_) if !proto::valid_size(cols, rows) => {
                    error(ErrorKind::Invalid, "invalid terminal size")
                }
                Some(s) => {
                    let mut st = s.state.lock();
                    if st.attached.as_ref().is_some_and(|a| a.conn == conn) {
                        st.screen.resize(cols, rows);
                        drop(st);
                        s.resize_pty(cols, rows);
                    }
                    ReplyBody::Done
                }
                None => not_found(),
            };
            let _ = tx.send(reply(body)).await;
        }
        Op::List => {
            let _ = tx
                .send(reply(ReplyBody::List {
                    sessions: host.list(),
                }))
                .await;
        }
        Op::Hold { id, attach, hold } => {
            let body = match host.get(id) {
                Some(s) => {
                    let mut st = s.state.lock();
                    if let Some(a) = st.attached.as_mut()
                        && a.conn == conn
                        && a.req == attach
                        && a.held != hold
                    {
                        a.held = hold;
                        // Its pump sends what waits; a waiting reader sees it go.
                        a.notify.notify_one();
                    }
                    ReplyBody::Done
                }
                None => not_found(),
            };
            let _ = tx.send(reply(body)).await;
        }
    }
}

/// Sends session `s`'s output on (it is ending: what it wrote last goes out, and its reader
/// does not wait for a hold).
fn release(s: &Session) {
    let mut st = s.state.lock();
    if let Some(a) = st.attached.as_mut().filter(|a| a.held) {
        a.held = false;
        a.notify.notify_one();
    }
    drop(st);
    s.wake.notify_all();
}

/// Attaches connection `conn` (writing to `tx`) to session `s` for request `req`, at `size`
/// if given: its queue starts with the screen and the program to resume with. Returns the
/// session's info, the attachment's generation and what wakes its pump.
fn attach(
    s: &Arc<Session>,
    conn: u64,
    req: u32,
    tx: &mpsc::Sender<Message>,
    size: Option<(u16, u16)>,
) -> (SessionInfo, u64, Arc<Notify>) {
    let mut st = s.state.lock();
    if let Some((cols, rows)) = size
        && st.screen.size() != (cols, rows)
    {
        st.screen.resize(cols, rows);
        s.resize_pty(cols, rows);
    }
    // Taken from another connection: it is told.
    s.detach_locked(&mut st);
    st.next_generation += 1;
    let generation = st.next_generation;
    let notify = Arc::new(Notify::new());
    let mut a = Attachment {
        conn,
        generation,
        tx: tx.clone(),
        queue: VecDeque::new(),
        bytes: 0,
        notify: notify.clone(),
        sent: 0,
        req,
        held: false,
    };
    let mut screen = 0;
    if size.is_some() {
        let snapshot = st.screen.snapshot();
        screen = snapshot.len() as u64;
        for chunk in snapshot.chunks(proto::MAX_DATA) {
            a.push(Item::Output(chunk.to_vec()));
        }
    }
    if size.is_some() && st.screen.resumes() {
        // The current program, whatever was told before.
        let program = st.screen.resume_program(s.is_ancestor);
        a.push(Item::Event(EventBody::Resume { program }));
    }
    st.screen.drop_queries();
    st.attached = Some(a);
    let info = SessionInfo {
        screen,
        ..s.info(&st)
    };
    (info, generation, notify)
}

/// Sends an attachment's queue to its connection, in order, until the session ends or the
/// attachment is replaced or dropped; nothing while it is held (see [`Op::Hold`]).
async fn pump(s: Arc<Session>, generation: u64, notify: Arc<Notify>, tx: mpsc::Sender<Message>) {
    loop {
        let items: Option<Vec<Item>> = {
            let mut st = s.state.lock();
            match st.attached.as_mut() {
                Some(a) if a.generation == generation && a.held => Some(Vec::new()),
                Some(a) if a.generation == generation => {
                    a.bytes = 0;
                    Some(a.queue.drain(..).collect())
                }
                _ => None,
            }
        };
        s.wake.notify_all();
        let Some(items) = items else { return };
        for msg in coalesce(s.id, items) {
            let last = matches!(
                msg,
                Message::Event(Event {
                    body: EventBody::Exited { .. },
                    ..
                })
            );
            if tx.send(msg).await.is_err() || last {
                return;
            }
            // Progress, for a reader waiting for this connection.
            let mut st = s.state.lock();
            match st.attached.as_mut() {
                Some(a) if a.generation == generation => a.sent += 1,
                _ => return,
            }
            drop(st);
            s.wake.notify_all();
        }
        notify.notified().await;
    }
}

/// Messages for queued items, with consecutive output joined into frames of up to
/// [`proto::MAX_DATA`] bytes.
fn coalesce(id: SessionId, items: Vec<Item>) -> Vec<Message> {
    let mut out = Vec::new();
    let mut data: Vec<u8> = Vec::new();
    let flush = |data: &mut Vec<u8>, out: &mut Vec<Message>| {
        for chunk in data.chunks(proto::MAX_DATA) {
            out.push(Message::Output {
                id,
                data: chunk.to_vec(),
            });
        }
        data.clear();
    };
    for item in items {
        match item {
            Item::Output(d) => {
                if data.len() + d.len() > proto::MAX_DATA {
                    flush(&mut data, &mut out);
                }
                data.extend_from_slice(&d);
            }
            Item::Event(body) => {
                flush(&mut data, &mut out);
                out.push(Message::Event(Event { id, body }));
            }
        }
    }
    flush(&mut data, &mut out);
    out
}

/// Starts a session for `spec` (blocking: it forks the program).
fn start(host: &Arc<Host>, spec: CreateSpec) -> io::Result<Arc<Session>> {
    let id = SessionId::random().ok_or_else(|| io::Error::other("no randomness"))?;
    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize {
            rows: spec.rows,
            cols: spec.cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| io::Error::other(format!("could not open a pseudo terminal: {e}")))?;
    let mut cmd = CommandBuilder::new(&spec.program);
    cmd.args(&spec.args);
    cmd.env_clear();
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    if let Some(dir) = &spec.cwd {
        cmd.cwd(dir);
    }
    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| io::Error::other(format!("could not start {}: {e}", spec.program)))?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(io::Error::other)?;
    let writer = pair.master.take_writer().map_err(io::Error::other)?;
    let pid = child.process_id();
    let mut screen = Screen::new(
        spec.cols,
        spec.rows,
        Some(spec.nonce.as_str()),
        spec.resume_token.as_deref(),
    );
    screen.set_first_process(pid);
    let (input_tx, input_rx) = mpsc::channel::<Vec<u8>>(INPUT_QUEUE);
    let session = Arc::new(Session {
        id,
        pid,
        started_at: unix_ms(),
        nonce: spec.nonce,
        meta: spec.meta,
        state: Mutex::new(State {
            screen,
            attached: None,
            next_generation: 0,
            output_ended: false,
        }),
        wake: Condvar::new(),
        input: input_tx,
        master: Mutex::new(Some(pair.master)),
        killer: Mutex::new(child.clone_killer()),
        is_ancestor: host.config.is_ancestor,
    });
    host.sessions.lock().insert(id, session.clone());
    host.recount();
    log::info!(
        "session {id} started ({} sessions)",
        host.sessions.lock().len()
    );

    std::thread::spawn(move || write_input(writer, input_rx));
    {
        let s = session.clone();
        std::thread::spawn(move || read_output(&s, reader));
    }
    {
        let s = session.clone();
        let host = Arc::downgrade(host);
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|st| st.exit_code());
            finish(&s, code);
            if let Some(host) = host.upgrade() {
                host.sessions.lock().remove(&s.id);
                host.recount();
                log::info!("session {} ended", s.id);
            }
        });
    }
    Ok(session)
}

fn write_input(mut writer: Box<dyn io::Write + Send>, mut rx: mpsc::Receiver<Vec<u8>>) {
    while let Some(data) = rx.blocking_recv() {
        if writer
            .write_all(&data)
            .and_then(|()| writer.flush())
            .is_err()
        {
            break;
        }
    }
}

/// The cursor position query ConPTY sends before anything else, and waits for.
const CURSOR_QUERY: &[u8] = b"\x1b[6n";

fn read_output(s: &Arc<Session>, mut reader: Box<dyn io::Read + Send>) {
    let mut buf = vec![0u8; 16 * 1024];
    let mut first = cfg!(windows);
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut data = &buf[..n];
        // ConPTY's startup query is answered here, at the top left of a new screen: the
        // terminal that would answer it may not be attached yet.
        if std::mem::take(&mut first)
            && let Some(rest) = data.strip_prefix(CURSOR_QUERY)
        {
            let _ = s.input.try_send(b"\x1b[1;1R".to_vec());
            data = rest;
        }
        if data.is_empty() {
            continue;
        }
        let now = unix_ms() / 1000;
        let mut st = s.state.lock();
        let changed = st.screen.feed(data, now);
        let resume = if changed {
            st.screen.resume_changed(s.is_ancestor)
        } else {
            None
        };
        let answers = if st.attached.is_some() {
            st.screen.drop_queries();
            Vec::new()
        } else {
            st.screen.take_answers()
        };
        if let Some(a) = st.attached.as_mut() {
            a.push(Item::Output(data.to_vec()));
            if let Some(program) = resume {
                a.push(Item::Event(EventBody::Resume { program }));
            }
            // The connection is behind: wait for it, while it keeps taking output or holds
            // the output back on purpose (its terminal is behind).
            let mut deadline = Instant::now() + STALL;
            let mut sent = st.attached.as_ref().map(|a| a.sent);
            while st.attached.as_ref().is_some_and(|a| a.bytes > HIGH_WATER) {
                let timed_out = s.wake.wait_until(&mut st, deadline).timed_out();
                let now_sent = st.attached.as_ref().map(|a| a.sent);
                let held = st.attached.as_ref().is_some_and(|a| a.held);
                if now_sent != sent || held {
                    sent = now_sent;
                    deadline = Instant::now() + STALL;
                } else if timed_out {
                    log::warn!("session {}: its connection fell behind; detached", s.id);
                    s.detach_locked(&mut st);
                    break;
                }
            }
        }
        drop(st);
        if !answers.is_empty() {
            let _ = s.input.try_send(answers);
        }
    }
    s.state.lock().output_ended = true;
    s.wake.notify_all();
}

/// The program of session `s` ended with `code`: after the rest of its output, the attached
/// connection is told, and the pseudo terminal is closed.
fn finish(s: &Arc<Session>, code: Option<u32>) {
    let deadline = Instant::now() + OUTPUT_GRACE;
    let mut st = s.state.lock();
    while !st.output_ended {
        if s.wake.wait_until(&mut st, deadline).timed_out() {
            break;
        }
    }
    if let Some(a) = st.attached.as_mut() {
        a.push(Item::Event(EventBody::Exited { code }));
    }
    drop(st);
    // Closing a pseudo console can wait for its console host: on this thread, after the rest.
    drop(s.master.lock().take());
}

/// Looks for registered programs that ended without saying so, while the host runs.
async fn prune_resumes(host: std::sync::Weak<Host>) {
    let mut tick = tokio::time::interval(RESUME_PRUNE);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let Some(host) = host.upgrade() else { return };
        let sessions: Vec<_> = host.sessions.lock().values().cloned().collect();
        for s in sessions {
            let mut st = s.state.lock();
            if !st.screen.resumes() || !st.screen.prune_resume(host.config.is_running) {
                continue;
            }
            if let Some(program) = st.screen.resume_changed(host.config.is_ancestor)
                && let Some(a) = st.attached.as_mut()
            {
                a.push(Item::Event(EventBody::Resume { program }));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_is_joined_into_frames_in_order() {
        let id = SessionId([1; 16]);
        let items = vec![
            Item::Output(b"a".to_vec()),
            Item::Output(b"b".to_vec()),
            Item::Event(EventBody::Detached),
            Item::Output(vec![b'x'; proto::MAX_DATA + 10]),
        ];
        let msgs = coalesce(id, items);
        assert_eq!(msgs.len(), 4);
        assert_eq!(
            msgs[0],
            Message::Output {
                id,
                data: b"ab".to_vec()
            }
        );
        assert!(matches!(msgs[1], Message::Event(_)));
        assert!(matches!(&msgs[2], Message::Output { data, .. } if data.len() == proto::MAX_DATA));
        assert!(matches!(&msgs[3], Message::Output { data, .. } if data.len() == 10));
    }
}
