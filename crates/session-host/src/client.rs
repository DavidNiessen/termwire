// SPDX-License-Identifier: GPL-3.0-or-later
//! The app's side of a connection to a session host: requests and their replies, and the
//! output and events of the sessions attached to it, all over one stream.
//!
//! The connection is read by one task that never waits for anyone: replies go to their
//! requests at once, and each session's output and events to a queue of its own ([`Events`]).
//! While a session's queue holds more than [`HOLD_HIGH`] bytes of output (its terminal is
//! behind), the host is asked to hold that session's output back ([`Op::Hold`]), until the
//! queue is down to [`HOLD_LOW`]; the host then keeps it, and the program waits once the
//! host's own queue is full. A host older than protocol version 3 cannot be asked: its
//! sessions' queues take whatever comes, as they always did.

use crate::proto::{
    self, CreateSpec, ErrorKind, EventBody, Hello, Message, Op, RefusedReason, ReplyBody, Request,
    ResumeProgram, SessionId, SessionInfo, Welcome,
};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt as _};
use tokio::sync::{Notify, mpsc, oneshot};

/// How long the host has to answer the hello.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the host has to answer a request.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// Messages waiting to be written.
const QUEUE: usize = 256;
/// Output of a session waiting in its [`Events`] above which the host is asked to hold the
/// session's output back (see the module docs).
pub const HOLD_HIGH: usize = 1024 * 1024;
/// Output of a held session waiting in its [`Events`] at or below which the host is asked to
/// send on.
pub const HOLD_LOW: usize = 256 * 1024;
/// The protocol version from which a host takes [`Op::Hold`].
const HOLD_VERSION: u16 = 3;

/// What happens in an attached session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostEvent {
    Output(Vec<u8>),
    /// The program to resume the terminal with (see [`EventBody::Resume`]).
    Resume(Option<ResumeProgram>),
    /// The session ended with this exit status.
    Exited(Option<u32>),
    /// Another connection took the session, or this one fell behind.
    Detached,
    /// The connection to the host ended.
    Lost,
}

#[derive(Debug, thiserror::Error)]
pub enum ClientError {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("the session host refused the connection ({0:?})")]
    Refused(RefusedReason),
    #[error("{message}")]
    Host { kind: ErrorKind, message: String },
    #[error("the session host closed the connection")]
    Closed,
    #[error("the session host did not answer in time")]
    Timeout,
    #[error("unexpected answer from the session host")]
    Protocol,
}

impl ClientError {
    /// The session is not (or no longer) on this host.
    pub fn is_not_found(&self) -> bool {
        matches!(
            self,
            Self::Host {
                kind: ErrorKind::NotFound,
                ..
            }
        )
    }
}

/// Holds and releases the writer is to tell the host (see [`Op::Hold`]): only the last wish
/// for each attachment counts, and the writer sends it ahead of what else is queued.
#[derive(Default)]
struct Holds {
    /// By session and the request that attached it.
    wanted: Mutex<HashMap<(SessionId, u32), bool>>,
    notify: Notify,
}

impl Holds {
    fn want(&self, id: SessionId, attach: u32, hold: bool) {
        self.wanted.lock().insert((id, attach), hold);
        self.notify.notify_one();
    }
}

/// A session's queue as both its ends count it.
#[derive(Default)]
struct Queued {
    /// Bytes of output in it.
    bytes: usize,
    /// The host was asked to hold the session's output back.
    held: bool,
    /// Its [`Events`] are gone.
    closed: bool,
}

/// What a session's queue shares between the connection's reader and its [`Events`].
struct RouteShared {
    /// The session, once the reply named it.
    id: OnceLock<SessionId>,
    /// The request that attached it.
    req: u32,
    queued: Mutex<Queued>,
    /// `None`: the host cannot be asked to hold (older than protocol version 3).
    holds: Option<Arc<Holds>>,
}

impl RouteShared {
    /// Counts `added` bytes of output into the queue and `taken` out of it, asking the host
    /// for a hold or a release as the marks are crossed.
    fn count(&self, added: usize, taken: usize) {
        let Some(holds) = &self.holds else { return };
        let Some(&id) = self.id.get() else { return };
        let mut q = self.queued.lock();
        if q.closed {
            return;
        }
        q.bytes = q.bytes.saturating_add(added).saturating_sub(taken);
        let hold = if q.held {
            q.bytes > HOLD_LOW
        } else {
            q.bytes > HOLD_HIGH
        };
        if hold != q.held {
            q.held = hold;
            holds.want(id, self.req, hold);
        }
    }
}

/// Where a session's events go (the reader's end of its [`Events`]).
struct Route {
    tx: mpsc::UnboundedSender<HostEvent>,
    shared: Arc<RouteShared>,
}

impl Route {
    /// Queues `event`; never waits.
    fn push(&self, event: HostEvent) {
        let n = match &event {
            HostEvent::Output(d) => d.len(),
            _ => 0,
        };
        // Counted before it can be taken.
        if n > 0 {
            self.shared.count(n, 0);
        }
        let _ = self.tx.send(event);
    }
}

/// The events of an attached session, from [`Client::create`] or [`Client::attach`]. Not
/// taking them holds the session's output back in the host (see the module docs).
pub struct Events {
    rx: mpsc::UnboundedReceiver<HostEvent>,
    shared: Arc<RouteShared>,
}

impl std::fmt::Debug for Events {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Events")
            .field("queued", &self.queued())
            .finish_non_exhaustive()
    }
}

impl Events {
    /// The next event; `None` once the connection is gone and everything was taken. Cancel
    /// safe.
    pub async fn recv(&mut self) -> Option<HostEvent> {
        let event = self.rx.recv().await;
        self.took(event.as_ref());
        event
    }

    /// The next event if one waits.
    pub fn try_recv(&mut self) -> Result<HostEvent, mpsc::error::TryRecvError> {
        let event = self.rx.try_recv();
        self.took(event.as_ref().ok());
        event
    }

    /// Bytes of output waiting to be taken (counted only where the host can hold them back).
    pub fn queued(&self) -> usize {
        self.shared.queued.lock().bytes
    }

    fn took(&self, event: Option<&HostEvent>) {
        if let Some(HostEvent::Output(d)) = event {
            self.shared.count(0, d.len());
        }
    }
}

impl Drop for Events {
    // A session whose events are no longer taken is not held back for them: its program
    // goes on until the session is detached or closed (what it writes meanwhile is dropped).
    fn drop(&mut self) {
        let mut q = self.shared.queued.lock();
        q.closed = true;
        if q.held
            && let (Some(holds), Some(&id)) = (&self.shared.holds, self.shared.id.get())
        {
            q.held = false;
            holds.want(id, self.shared.req, false);
        }
    }
}

struct Pending {
    reply: oneshot::Sender<ReplyBody>,
    /// Where the session's events go once the reply names it (create, attach): set before
    /// the next message is read, so no output is lost.
    route: Option<Route>,
}

struct Shared {
    pending: Mutex<HashMap<u32, Pending>>,
    routes: Mutex<HashMap<SessionId, Route>>,
    next_req: AtomicU32,
    closed: AtomicBool,
    holds: Arc<Holds>,
    /// The writer, for requests of the connection's own (it does not keep it open).
    out: mpsc::WeakSender<Message>,
}

impl Shared {
    /// Sends a request whose answer nobody waits for.
    fn send_unanswered(&self, op: Op) {
        let Some(tx) = self.out.upgrade() else { return };
        let req = self.next_req.fetch_add(1, Ordering::SeqCst);
        let msg = Message::Request(Request { req, op });
        if let Err(mpsc::error::TrySendError::Full(msg)) = tx.try_send(msg) {
            tokio::spawn(async move {
                let _ = tx.send(msg).await;
            });
        }
    }
}

/// A connection to a session host.
pub struct Client {
    tx: mpsc::Sender<Message>,
    shared: Arc<Shared>,
    welcome: Welcome,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client")
            .field("welcome", &self.welcome)
            .finish_non_exhaustive()
    }
}

impl Client {
    /// Says hello on `stream` with `token`; `client` names the app for the host's log.
    pub async fn connect<S>(stream: S, token: &str, client: &str) -> Result<Self, ClientError>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (mut r, mut w) = tokio::io::split(stream);
        let hello = Message::Hello(Hello {
            token: token.to_owned(),
            min: proto::MIN_PROTOCOL_VERSION,
            max: proto::PROTOCOL_VERSION,
            client: client.to_owned(),
        });
        proto::write_message(&mut w, &hello).await?;
        let answer = tokio::time::timeout(HELLO_TIMEOUT, proto::read_message(&mut r))
            .await
            .map_err(|_| ClientError::Timeout)??;
        let welcome = match answer {
            Some(Message::Welcome(w)) => w,
            Some(Message::Refused(r)) => return Err(ClientError::Refused(r.reason)),
            None => return Err(ClientError::Closed),
            Some(_) => return Err(ClientError::Protocol),
        };
        let (tx, mut rx) = mpsc::channel::<Message>(QUEUE);
        let shared = Arc::new(Shared {
            pending: Mutex::default(),
            routes: Mutex::default(),
            next_req: AtomicU32::new(0),
            closed: AtomicBool::new(false),
            holds: Arc::default(),
            out: tx.downgrade(),
        });
        let writer = shared.clone();
        tokio::spawn(async move {
            loop {
                let msg = tokio::select! {
                    biased;
                    () = writer.holds.notify.notified() => {
                        let wanted: Vec<_> = writer.holds.wanted.lock().drain().collect();
                        let mut failed = false;
                        for ((id, attach), hold) in wanted {
                            // Its answer is not waited for (see `Client::tell`).
                            let req = writer.next_req.fetch_add(1, Ordering::SeqCst);
                            let op = Op::Hold { id, attach, hold };
                            let msg = Message::Request(Request { req, op });
                            if proto::write_message(&mut w, &msg).await.is_err() {
                                failed = true;
                                break;
                            }
                        }
                        if failed {
                            break;
                        }
                        continue;
                    }
                    msg = rx.recv() => msg,
                };
                let Some(msg) = msg else { break };
                if proto::write_message(&mut w, &msg).await.is_err() {
                    break;
                }
            }
            let _ = w.shutdown().await;
        });
        let reader = shared.clone();
        tokio::spawn(async move {
            while let Ok(Some(msg)) = proto::read_message(&mut r).await {
                if !dispatch(&reader, msg) {
                    break;
                }
            }
            reader.closed.store(true, Ordering::SeqCst);
            reader.pending.lock().clear();
            for (_, route) in reader.routes.lock().drain() {
                route.push(HostEvent::Lost);
            }
        });
        Ok(Self {
            tx,
            shared,
            welcome,
        })
    }

    /// What the host said when the connection started (its build and the protocol version).
    pub fn welcome(&self) -> &Welcome {
        &self.welcome
    }

    /// Whether the connection is still open.
    pub fn is_alive(&self) -> bool {
        !self.shared.closed.load(Ordering::SeqCst) && !self.tx.is_closed()
    }

    async fn call(&self, op: Op) -> Result<ReplyBody, ClientError> {
        let req = self.shared.next_req.fetch_add(1, Ordering::SeqCst);
        self.call_as(req, op, None).await
    }

    /// [`Self::call`] as request `req`, whose reply names a session whose events go to
    /// `route` if given.
    async fn call_as(
        &self,
        req: u32,
        op: Op,
        route: Option<Route>,
    ) -> Result<ReplyBody, ClientError> {
        // A late answer that starts or attaches a session is still seen (see `dispatch`).
        let keep_on_timeout = route.is_some();
        let (reply, answer) = oneshot::channel();
        self.shared
            .pending
            .lock()
            .insert(req, Pending { reply, route });
        if self.shared.closed.load(Ordering::SeqCst) {
            self.shared.pending.lock().remove(&req);
            return Err(ClientError::Closed);
        }
        let sent = self.tx.send(Message::Request(Request { req, op })).await;
        if sent.is_err() {
            self.shared.pending.lock().remove(&req);
            return Err(ClientError::Closed);
        }
        let body = match tokio::time::timeout(REQUEST_TIMEOUT, answer).await {
            Ok(Ok(body)) => body,
            Ok(Err(_)) => return Err(ClientError::Closed),
            Err(_) => {
                if !keep_on_timeout {
                    self.shared.pending.lock().remove(&req);
                }
                return Err(ClientError::Timeout);
            }
        };
        match body {
            ReplyBody::Error { kind, message } => Err(ClientError::Host { kind, message }),
            body => Ok(body),
        }
    }

    /// A new request number with the queue its session's events are to go to.
    fn route(&self) -> (u32, Route, Events) {
        let req = self.shared.next_req.fetch_add(1, Ordering::SeqCst);
        let holds = (self.welcome.version >= HOLD_VERSION).then(|| self.shared.holds.clone());
        let shared = Arc::new(RouteShared {
            id: OnceLock::new(),
            req,
            queued: Mutex::default(),
            holds,
        });
        let (tx, rx) = mpsc::unbounded_channel();
        let route = Route {
            tx,
            shared: shared.clone(),
        };
        (req, route, Events { rx, shared })
    }

    /// Starts a session (attached to this connection) and returns it with its events.
    pub async fn create(&self, spec: CreateSpec) -> Result<(SessionInfo, Events), ClientError> {
        let (req, route, events) = self.route();
        match self.call_as(req, Op::Create { spec }, Some(route)).await? {
            ReplyBody::Created { info } => Ok((info, events)),
            _ => Err(ClientError::Protocol),
        }
    }

    /// Attaches to session `id` at `cols` × `rows`: its events start with its screen.
    pub async fn attach(
        &self,
        id: SessionId,
        cols: u16,
        rows: u16,
    ) -> Result<(SessionInfo, Events), ClientError> {
        let (req, route, events) = self.route();
        match self
            .call_as(req, Op::Attach { id, cols, rows }, Some(route))
            .await?
        {
            ReplyBody::Attached { info } => Ok((info, events)),
            _ => Err(ClientError::Protocol),
        }
    }

    pub async fn list(&self) -> Result<Vec<SessionInfo>, ClientError> {
        match self.call(Op::List).await? {
            ReplyBody::List { sessions } => Ok(sessions),
            _ => Err(ClientError::Protocol),
        }
    }

    /// Leaves session `id` running without this connection.
    pub async fn detach(&self, id: SessionId) -> Result<(), ClientError> {
        self.forget(id);
        self.call(Op::Detach { id }).await.map(drop)
    }

    /// Ends session `id`.
    pub async fn close(&self, id: SessionId) -> Result<(), ClientError> {
        self.call(Op::Close { id }).await.map(drop)
    }

    /// Ends session `id` and every process its program started (from protocol version 2;
    /// with an older host, as [`Self::close`]).
    pub async fn kill(&self, id: SessionId) -> Result<(), ClientError> {
        let op = if self.welcome.version >= 2 {
            Op::Kill { id }
        } else {
            Op::Close { id }
        };
        self.call(op).await.map(drop)
    }

    pub async fn resize(&self, id: SessionId, cols: u16, rows: u16) -> Result<(), ClientError> {
        self.call(Op::Resize { id, cols, rows }).await.map(drop)
    }

    /// Sends a request whose answer nobody waits for (it is ignored when it comes), in order
    /// with the other requests and input.
    async fn tell(&self, op: Op) -> Result<(), ClientError> {
        let req = self.shared.next_req.fetch_add(1, Ordering::SeqCst);
        self.tx
            .send(Message::Request(Request { req, op }))
            .await
            .map_err(|_| ClientError::Closed)
    }

    /// [`Self::resize`] without waiting for the answer (see [`Self::tell`]).
    pub async fn tell_resize(
        &self,
        id: SessionId,
        cols: u16,
        rows: u16,
    ) -> Result<(), ClientError> {
        self.tell(Op::Resize { id, cols, rows }).await
    }

    /// [`Self::kill`] without waiting for the answer (see [`Self::tell`]).
    pub async fn tell_kill(&self, id: SessionId) -> Result<(), ClientError> {
        let op = if self.welcome.version >= 2 {
            Op::Kill { id }
        } else {
            Op::Close { id }
        };
        self.tell(op).await
    }

    /// Types `data` into session `id` (in order with earlier input).
    pub async fn input(&self, id: SessionId, data: &[u8]) -> Result<(), ClientError> {
        for chunk in data.chunks(proto::MAX_DATA) {
            self.tx
                .send(Message::Input {
                    id,
                    data: chunk.to_vec(),
                })
                .await
                .map_err(|_| ClientError::Closed)?;
        }
        Ok(())
    }

    /// Stops passing on the events of session `id`.
    pub fn forget(&self, id: SessionId) {
        self.shared.routes.lock().remove(&id);
    }
}

/// Handles a message from the host; `false` ends the connection. Never waits (see the module
/// docs).
fn dispatch(shared: &Shared, msg: Message) -> bool {
    match msg {
        Message::Reply(reply) => {
            let Some(p) = shared.pending.lock().remove(&reply.req) else {
                return true;
            };
            let session = match &reply.body {
                ReplyBody::Created { info } => Some((info.id, true)),
                ReplyBody::Attached { info } => Some((info.id, false)),
                _ => None,
            };
            if let (Some(route), Some((id, _))) = (p.route, session) {
                let _ = route.shared.id.set(id);
                shared.routes.lock().insert(id, route);
            }
            if p.reply.send(reply.body).is_err()
                && let Some((id, created)) = session
            {
                // Nobody waits for it anymore (the request timed out, or was given up): a
                // session started for nobody ends, one attached for nobody is let go.
                shared.routes.lock().remove(&id);
                shared.send_unanswered(if created {
                    Op::Close { id }
                } else {
                    Op::Detach { id }
                });
            }
            true
        }
        Message::Output { id, data } => {
            if let Some(route) = shared.routes.lock().get(&id) {
                route.push(HostEvent::Output(data));
            }
            true
        }
        Message::Event(ev) => {
            let (event, last) = match ev.body {
                EventBody::Resume { program } => (HostEvent::Resume(program), false),
                EventBody::Exited { code } => (HostEvent::Exited(code), true),
                EventBody::Detached => (HostEvent::Detached, true),
            };
            let mut routes = shared.routes.lock();
            if last {
                if let Some(route) = routes.remove(&ev.id) {
                    route.push(event);
                }
            } else if let Some(route) = routes.get(&ev.id) {
                route.push(event);
            }
            true
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use crate::proto::{Reply, SessionInfo};
    use tokio::io::{DuplexStream, ReadHalf, WriteHalf};

    fn info(id: SessionId) -> SessionInfo {
        SessionInfo {
            id,
            pid: None,
            started_at: 0,
            cols: 80,
            rows: 24,
            title: None,
            cwd: None,
            running: None,
            attached: true,
            full_screen: false,
            nonce: String::new(),
            meta: String::new(),
            screen: 0,
        }
    }

    fn spec() -> CreateSpec {
        CreateSpec {
            program: "/bin/sh".into(),
            args: Vec::new(),
            env: Vec::new(),
            cwd: None,
            cols: 80,
            rows: 24,
            nonce: String::new(),
            resume_token: None,
            meta: String::new(),
        }
    }

    /// A host speaking protocol `version` at the other end of a client.
    struct FakeHost {
        r: ReadHalf<DuplexStream>,
        w: WriteHalf<DuplexStream>,
    }

    impl FakeHost {
        async fn start(version: u16) -> (Self, Client) {
            let (ours, theirs) = tokio::io::duplex(64 * 1024);
            let (r, w) = tokio::io::split(theirs);
            let mut host = Self { r, w };
            let client = tokio::spawn(Client::connect(ours, "t", "test"));
            assert!(matches!(host.read().await, Message::Hello(_)));
            host.send(Message::Welcome(Welcome {
                version,
                build: "fake".into(),
                pid: 1,
            }))
            .await;
            let client = client.await.expect("joined").expect("welcomed");
            (host, client)
        }

        async fn read(&mut self) -> Message {
            tokio::time::timeout(Duration::from_secs(5), proto::read_message(&mut self.r))
                .await
                .expect("in time")
                .expect("read")
                .expect("a message")
        }

        async fn request(&mut self) -> Request {
            match self.read().await {
                Message::Request(r) => r,
                other => panic!("{other:?}"),
            }
        }

        async fn send(&mut self, msg: Message) {
            proto::write_message(&mut self.w, &msg)
                .await
                .expect("write");
        }

        async fn reply(&mut self, req: u32, body: ReplyBody) {
            self.send(Message::Reply(Reply { req, body })).await;
        }

        /// `n` bytes of output of session `id`, in frames as large as they go.
        async fn output(&mut self, id: SessionId, n: usize) {
            let mut left = n;
            while left > 0 {
                let len = left.min(proto::MAX_DATA);
                let data = vec![b'y'; len];
                self.send(Message::Output { id, data }).await;
                left -= len;
            }
        }

        /// Answers a create with session `id`; returns the request number.
        async fn created(&mut self, id: SessionId) -> u32 {
            let req = self.request().await;
            assert!(matches!(req.op, Op::Create { .. }));
            self.reply(req.req, ReplyBody::Created { info: info(id) })
                .await;
            req.req
        }

        /// Answers a list, after which nothing else came.
        async fn listed(&mut self) {
            let req = self.request().await;
            assert_eq!(req.op, Op::List);
            self.reply(req.req, ReplyBody::List { sessions: vec![] })
                .await;
        }
    }

    /// Takes at least `n` bytes of output from `events` (whole frames); returns how many.
    async fn take(events: &mut Events, n: usize) -> usize {
        let mut got = 0;
        while got < n {
            match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
                Ok(Some(HostEvent::Output(d))) => got += d.len(),
                other => panic!("{other:?}"),
            }
        }
        got
    }

    #[tokio::test]
    async fn a_session_behind_is_held_by_the_host_while_replies_go_on() {
        let (mut host, client) = FakeHost::start(3).await;
        let client = Arc::new(client);
        let id = SessionId([1; 16]);
        let creating = {
            let client = client.clone();
            tokio::spawn(async move { client.create(spec()).await })
        };
        let attach = host.created(id).await;
        let (_, mut events) = creating.await.expect("joined").expect("created");
        // Its terminal is behind: nothing is taken.
        host.output(id, HOLD_HIGH + 1).await;
        let req = host.request().await;
        assert_eq!(
            req.op,
            Op::Hold {
                id,
                attach,
                hold: true
            }
        );
        assert_eq!(events.queued(), HOLD_HIGH + 1);
        // The connection is read on meanwhile.
        let listing = {
            let client = client.clone();
            tokio::spawn(async move { client.list().await })
        };
        host.listed().await;
        listing.await.expect("joined").expect("listed");
        // Taken down to the low mark: sent on.
        let before = events.queued();
        let taken = take(&mut events, before - HOLD_LOW).await;
        assert_eq!(events.queued(), before - taken);
        assert!(events.queued() <= HOLD_LOW);
        let req = host.request().await;
        assert_eq!(
            req.op,
            Op::Hold {
                id,
                attach,
                hold: false
            }
        );
    }

    #[tokio::test]
    async fn events_no_longer_taken_release_their_session() {
        let (mut host, client) = FakeHost::start(3).await;
        let client = Arc::new(client);
        let id = SessionId([2; 16]);
        let creating = {
            let client = client.clone();
            tokio::spawn(async move { client.create(spec()).await })
        };
        let attach = host.created(id).await;
        let (_, events) = creating.await.expect("joined").expect("created");
        host.output(id, HOLD_HIGH + 1).await;
        assert!(matches!(
            host.request().await.op,
            Op::Hold { hold: true, .. }
        ));
        drop(events);
        assert_eq!(
            host.request().await.op,
            Op::Hold {
                id,
                attach,
                hold: false
            }
        );
        // What comes for it from now on is dropped, and never asks for a hold.
        host.output(id, HOLD_HIGH * 2).await;
        let listing = {
            let client = client.clone();
            tokio::spawn(async move { client.list().await })
        };
        host.listed().await;
        listing.await.expect("joined").expect("listed");
    }

    #[tokio::test]
    async fn an_older_host_is_never_asked_to_hold() {
        let (mut host, client) = FakeHost::start(2).await;
        let client = Arc::new(client);
        let id = SessionId([3; 16]);
        let creating = {
            let client = client.clone();
            tokio::spawn(async move { client.create(spec()).await })
        };
        host.created(id).await;
        let (_, mut events) = creating.await.expect("joined").expect("created");
        // Far more than the high mark, not taken: all of it is read and kept.
        host.output(id, HOLD_HIGH * 3).await;
        let listing = {
            let client = client.clone();
            tokio::spawn(async move { client.list().await })
        };
        // The next request is the list: no hold came before it.
        host.listed().await;
        listing.await.expect("joined").expect("listed");
        assert_eq!(take(&mut events, HOLD_HIGH * 3).await, HOLD_HIGH * 3);
        assert_eq!(events.queued(), 0);
    }

    #[test]
    fn a_session_started_for_nobody_is_closed() {
        let (tx, mut rx) = mpsc::channel(4);
        let shared = Shared {
            pending: Mutex::default(),
            routes: Mutex::default(),
            next_req: AtomicU32::new(10),
            closed: AtomicBool::new(false),
            holds: Arc::default(),
            out: tx.downgrade(),
        };
        let id = SessionId([7; 16]);
        for (req, body, want) in [
            (1, ReplyBody::Created { info: info(id) }, Op::Close { id }),
            (2, ReplyBody::Attached { info: info(id) }, Op::Detach { id }),
        ] {
            // The caller gave up waiting.
            let (reply, answer) = oneshot::channel();
            drop(answer);
            let (events_tx, _events) = mpsc::unbounded_channel();
            let route = Route {
                tx: events_tx,
                shared: Arc::new(RouteShared {
                    id: OnceLock::new(),
                    req,
                    queued: Mutex::default(),
                    holds: None,
                }),
            };
            shared.pending.lock().insert(
                req,
                Pending {
                    reply,
                    route: Some(route),
                },
            );
            assert!(dispatch(
                &shared,
                Message::Reply(proto::Reply { req, body })
            ));
            assert!(shared.routes.lock().is_empty());
            match rx.try_recv().unwrap() {
                Message::Request(r) => assert_eq!(r.op, want),
                other => panic!("{other:?}"),
            }
        }
    }
}
