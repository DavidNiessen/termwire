// SPDX-License-Identifier: GPL-3.0-or-later
//! The app's side of a connection to a session host: requests and their replies, and the
//! output and events of the sessions attached to it, all over one stream.

use crate::proto::{
    self, CreateSpec, ErrorKind, EventBody, Hello, Message, Op, RefusedReason, ReplyBody, Request,
    ResumeProgram, SessionId, SessionInfo, Welcome,
};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt as _};
use tokio::sync::{mpsc, oneshot};

/// How long the host has to answer the hello.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the host has to answer a request.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// Messages waiting to be written.
const QUEUE: usize = 256;
/// Events (output frames of up to [`proto::MAX_DATA`] bytes) of one session waiting to be
/// taken. While a session's are not taken (its terminal is behind), the connection stops
/// reading, so the host's own flow control holds the program back.
const ROUTE_QUEUE: usize = 32;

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

type Route = mpsc::Sender<HostEvent>;

struct Pending {
    reply: oneshot::Sender<ReplyBody>,
    /// Where the session's events go once the reply names it (create, attach): set before
    /// the next message is read, so no output is lost.
    route: Option<Route>,
}

#[derive(Default)]
struct Shared {
    pending: Mutex<HashMap<u32, Pending>>,
    routes: Mutex<HashMap<SessionId, Route>>,
    next_req: AtomicU32,
    closed: AtomicBool,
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
        let shared = Arc::new(Shared::default());
        let (tx, mut rx) = mpsc::channel::<Message>(QUEUE);
        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if proto::write_message(&mut w, &msg).await.is_err() {
                    break;
                }
            }
            let _ = w.shutdown().await;
        });
        let reader = shared.clone();
        tokio::spawn(async move {
            while let Ok(Some(msg)) = proto::read_message(&mut r).await {
                if !dispatch(&reader, msg).await {
                    break;
                }
            }
            reader.closed.store(true, Ordering::SeqCst);
            reader.pending.lock().clear();
            let routes: Vec<Route> = reader.routes.lock().drain().map(|(_, r)| r).collect();
            for route in routes {
                let _ = route.send(HostEvent::Lost).await;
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

    async fn call(&self, op: Op, route: Option<Route>) -> Result<ReplyBody, ClientError> {
        let req = self.shared.next_req.fetch_add(1, Ordering::SeqCst);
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
                self.shared.pending.lock().remove(&req);
                return Err(ClientError::Timeout);
            }
        };
        match body {
            ReplyBody::Error { kind, message } => Err(ClientError::Host { kind, message }),
            body => Ok(body),
        }
    }

    /// Starts a session (attached to this connection) and returns it with its events.
    pub async fn create(
        &self,
        spec: CreateSpec,
    ) -> Result<(SessionInfo, mpsc::Receiver<HostEvent>), ClientError> {
        let (route, events) = mpsc::channel(ROUTE_QUEUE);
        match self.call(Op::Create { spec }, Some(route)).await? {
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
    ) -> Result<(SessionInfo, mpsc::Receiver<HostEvent>), ClientError> {
        let (route, events) = mpsc::channel(ROUTE_QUEUE);
        match self
            .call(Op::Attach { id, cols, rows }, Some(route))
            .await?
        {
            ReplyBody::Attached { info } => Ok((info, events)),
            _ => Err(ClientError::Protocol),
        }
    }

    pub async fn list(&self) -> Result<Vec<SessionInfo>, ClientError> {
        match self.call(Op::List, None).await? {
            ReplyBody::List { sessions } => Ok(sessions),
            _ => Err(ClientError::Protocol),
        }
    }

    /// Leaves session `id` running without this connection.
    pub async fn detach(&self, id: SessionId) -> Result<(), ClientError> {
        self.forget(id);
        self.call(Op::Detach { id }, None).await.map(drop)
    }

    /// Ends session `id`.
    pub async fn close(&self, id: SessionId) -> Result<(), ClientError> {
        self.call(Op::Close { id }, None).await.map(drop)
    }

    /// Ends session `id` and every process its program started (from protocol version 2;
    /// with an older host, as [`Self::close`]).
    pub async fn kill(&self, id: SessionId) -> Result<(), ClientError> {
        let op = if self.welcome.version >= 2 {
            Op::Kill { id }
        } else {
            Op::Close { id }
        };
        self.call(op, None).await.map(drop)
    }

    pub async fn resize(&self, id: SessionId, cols: u16, rows: u16) -> Result<(), ClientError> {
        self.call(Op::Resize { id, cols, rows }, None)
            .await
            .map(drop)
    }

    /// Sends a request whose answer nobody waits for (it is ignored when it comes), in order
    /// with the other requests and input. For a session whose events are not taken meanwhile:
    /// its answer may be queued behind them (see [`ROUTE_QUEUE`]).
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

/// Handles a message from the host; `false` ends the connection. Waits while the session's
/// events are not taken (see [`ROUTE_QUEUE`]).
async fn dispatch(shared: &Shared, msg: Message) -> bool {
    match msg {
        Message::Reply(reply) => {
            let Some(p) = shared.pending.lock().remove(&reply.req) else {
                return true;
            };
            if let (Some(route), ReplyBody::Created { info } | ReplyBody::Attached { info }) =
                (p.route, &reply.body)
            {
                shared.routes.lock().insert(info.id, route);
            }
            let _ = p.reply.send(reply.body);
            true
        }
        Message::Output { id, data } => {
            let route = shared.routes.lock().get(&id).cloned();
            if let Some(route) = route {
                let _ = route.send(HostEvent::Output(data)).await;
            }
            true
        }
        Message::Event(ev) => {
            let (event, last) = match ev.body {
                EventBody::Resume { program } => (HostEvent::Resume(program), false),
                EventBody::Exited { code } => (HostEvent::Exited(code), true),
                EventBody::Detached => (HostEvent::Detached, true),
            };
            let route = {
                let mut routes = shared.routes.lock();
                if last {
                    routes.remove(&ev.id)
                } else {
                    routes.get(&ev.id).cloned()
                }
            };
            if let Some(route) = route {
                let _ = route.send(event).await;
            }
            true
        }
        _ => false,
    }
}
