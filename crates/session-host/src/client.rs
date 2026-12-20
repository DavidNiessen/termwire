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

type Route = mpsc::UnboundedSender<HostEvent>;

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
            out: tx.downgrade(),
        });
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
                if !dispatch(&reader, msg) {
                    break;
                }
            }
            reader.closed.store(true, Ordering::SeqCst);
            reader.pending.lock().clear();
            for (_, route) in reader.routes.lock().drain() {
                let _ = route.send(HostEvent::Lost);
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

    /// Starts a session (attached to this connection) and returns it with its events.
    pub async fn create(
        &self,
        spec: CreateSpec,
    ) -> Result<(SessionInfo, mpsc::UnboundedReceiver<HostEvent>), ClientError> {
        let (route, events) = mpsc::unbounded_channel();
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
    ) -> Result<(SessionInfo, mpsc::UnboundedReceiver<HostEvent>), ClientError> {
        let (route, events) = mpsc::unbounded_channel();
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

/// Handles a message from the host; `false` ends the connection.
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
                let _ = route.send(HostEvent::Output(data));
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
            if let Some(route) = routes.get(&ev.id) {
                let _ = route.send(event);
            }
            if last {
                routes.remove(&ev.id);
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

    #[test]
    fn a_session_started_for_nobody_is_closed() {
        let (tx, mut rx) = mpsc::channel(4);
        let shared = Shared {
            pending: Mutex::default(),
            routes: Mutex::default(),
            next_req: AtomicU32::new(10),
            closed: AtomicBool::new(false),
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
            let (route, _events) = mpsc::unbounded_channel();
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
