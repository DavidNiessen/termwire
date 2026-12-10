// SPDX-License-Identifier: GPL-3.0-or-later
//! Where programs run: on this device ([`LocalExec`]), on a host over SSH ([`SshExec`]) or
//! inside a container reached through one of those ([`Prefixed`]).
//!
//! A program is always an argument vector, never a command line: [`LocalExec`] starts it
//! directly, [`SshExec`] quotes every word for the server's shell ([`quote::sh_words`]) and
//! [`Prefixed`] puts the words that enter a container (`docker exec -i <id>`) in front, so
//! nothing a container, a file name or a user typed is ever read as shell syntax on the way.
//!
//! Every place offers the same three ways to run a program, those the app's features need:
//!
//! * [`Exec::output`]: run it to the end and collect stdout and stderr, with stdin, a size
//!   limit and a timeout (git, probes, file operations);
//! * [`Exec::events`]: its output as it arrives, stopped when no longer wanted (search, git
//!   fetch and push with progress);
//! * [`Exec::stream`]: its stdin and stdout as one byte stream (file reads and writes).

mod container;
mod local;
pub mod quote;
mod ssh;

use async_trait::async_trait;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};

pub use container::InContainer;
pub use local::LocalExec;
pub use ssh::SshExec;
/// Options of [`Exec::output`]: stdin, a limit on stdout + stderr and a timeout. `env` is only
/// honoured over SSH where the server accepts the variables, and on this device.
pub use ssh_engine::ExecOptions;
/// What [`Exec::output`] collected.
pub use ssh_engine::ExecOutput as Output;
/// An event of a program started with [`Exec::events`]: `Data` (stdout), `ExtendedData` with
/// `ext == 1` (stderr), `ExitStatus`, `ExitSignal`, `Eof` and, last, `Closed`.
pub use ssh_engine::ShellEvent as Event;

/// Why a program could not be run (not: why it failed; see its exit status for that).
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ExecError {
    /// The program is not installed on this device.
    #[error("{0} was not found")]
    NotFound(String),
    /// The server (or this device) refused to start it.
    #[error("refused: {0}")]
    Refused(String),
    #[error("timed out after {0:?}")]
    Timeout(Duration),
    /// It wrote more than [`ExecOptions::max_output`] bytes.
    #[error("output limit of {0} bytes exceeded")]
    OutputLimit(usize),
    #[error("{0}")]
    Io(String),
    /// The SSH connection failed (closed, a protocol error).
    #[error(transparent)]
    Ssh(ssh_engine::SshError),
}

impl From<ssh_engine::SshError> for ExecError {
    fn from(e: ssh_engine::SshError) -> Self {
        use ssh_engine::SshError as S;
        match e {
            S::Timeout(t) => Self::Timeout(t),
            S::OutputLimit(n) => Self::OutputLimit(n),
            S::Refused(m) => Self::Refused(m),
            other => Self::Ssh(other),
        }
    }
}

/// A place programs run.
#[async_trait]
pub trait Exec: Send + Sync + fmt::Debug {
    /// Names the place and how it is reached, for caches: equal keys mean the same programs
    /// and files (this device, one SSH connection, a container through one of those).
    fn key(&self) -> String;

    /// Whether programs can no longer run there (its SSH connection closed).
    fn is_closed(&self) -> bool {
        false
    }

    /// Runs `argv` to the end and collects its output.
    async fn output(&self, argv: &[String], opts: ExecOptions) -> Result<Output, ExecError>;

    /// Starts `argv`, writes `stdin` to it (followed by EOF) and returns its events as they
    /// arrive. Dropping them, or [`Events::kill`], stops the program.
    async fn events(&self, argv: &[String], stdin: Option<&[u8]>) -> Result<Events, ExecError>;

    /// Starts `argv` with its stdin and stdout as one byte stream; shutting down the write
    /// side closes its stdin. Dropping the stream stops the program.
    async fn stream(&self, argv: &[String]) -> Result<Stream, ExecError>;
}

/// The events of a program started with [`Exec::events`].
pub struct Events(EventsInner);

enum EventsInner {
    Ssh(ssh_engine::ExecEvents),
    Local(local::LocalEvents),
}

impl fmt::Debug for Events {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Events").finish_non_exhaustive()
    }
}

impl Events {
    /// The next event; `None` after [`Event::Closed`]. Cancel-safe.
    pub async fn next(&mut self) -> Option<Event> {
        match &mut self.0 {
            EventsInner::Ssh(e) => e.next().await,
            EventsInner::Local(e) => e.next().await,
        }
    }

    /// Stops the program (`SIGTERM` over SSH, which servers may ignore; killed on this device).
    pub async fn kill(self) {
        match self.0 {
            EventsInner::Ssh(e) => e.kill().await,
            EventsInner::Local(e) => e.kill().await,
        }
    }
}

/// Both directions of a [`Stream`].
pub trait Duplex: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Duplex for T {}

/// The stdin and stdout of a program started with [`Exec::stream`].
pub struct Stream {
    io: Box<dyn Duplex>,
    stderr: Arc<dyn Fn() -> String + Send + Sync>,
}

impl fmt::Debug for Stream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Stream").finish_non_exhaustive()
    }
}

impl Stream {
    /// What the program wrote to stderr so far (lossy UTF-8, bounded), for error messages.
    #[must_use]
    pub fn stderr(&self) -> String {
        (self.stderr)()
    }

    /// Returns a function reading the program's stderr, usable after the stream was moved.
    #[must_use]
    pub fn stderr_reader(&self) -> Arc<dyn Fn() -> String + Send + Sync> {
        self.stderr.clone()
    }
}

impl AsyncRead for Stream {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().io).poll_read(cx, buf)
    }
}

impl AsyncWrite for Stream {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.get_mut().io).poll_write(cx, buf)
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().io).poll_flush(cx)
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().io).poll_shutdown(cx)
    }
}

/// Programs run through another place with words in front of them: `docker exec -i <id>`
/// runs them in a container, `kubectl exec -i <pod> --` in a pod.
#[derive(Debug, Clone)]
pub struct Prefixed {
    inner: Arc<dyn Exec>,
    prefix: Vec<String>,
}

impl Prefixed {
    /// Runs programs through `inner`, each after the words of `prefix`.
    #[must_use]
    pub fn new(inner: Arc<dyn Exec>, prefix: Vec<String>) -> Self {
        Self { inner, prefix }
    }

    /// The place the prefixed programs are started from.
    #[must_use]
    pub fn inner(&self) -> &Arc<dyn Exec> {
        &self.inner
    }

    fn argv(&self, argv: &[String]) -> Vec<String> {
        self.prefix.iter().chain(argv).cloned().collect()
    }
}

#[async_trait]
impl Exec for Prefixed {
    fn key(&self) -> String {
        format!("{} {}", self.inner.key(), quote::sh_words(&self.prefix))
    }

    fn is_closed(&self) -> bool {
        self.inner.is_closed()
    }

    async fn output(&self, argv: &[String], opts: ExecOptions) -> Result<Output, ExecError> {
        self.inner.output(&self.argv(argv), opts).await
    }

    async fn events(&self, argv: &[String], stdin: Option<&[u8]>) -> Result<Events, ExecError> {
        self.inner.events(&self.argv(argv), stdin).await
    }

    async fn stream(&self, argv: &[String]) -> Result<Stream, ExecError> {
        self.inner.stream(&self.argv(argv)).await
    }
}

/// `words` as an argument vector.
#[must_use]
pub fn argv<S: AsRef<str>>(words: &[S]) -> Vec<String> {
    words.iter().map(|w| w.as_ref().to_owned()).collect()
}
