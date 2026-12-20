// SPDX-License-Identifier: GPL-3.0-or-later
//! Interactive shells (PTY) and command execution.

use crate::connection::Connection;
use crate::error::SshError;
use crate::handler::Shared;
use crate::x11::{MIT_MAGIC_COOKIE, X11Forward};
use russh::client::Msg;
use russh::{ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Sig};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::mpsc;

/// Parameters of [`Connection::open_shell`].
#[derive(Debug, Clone)]
pub struct ShellRequest {
    /// `TERM` value, e.g. `xterm-256color`.
    pub term: String,
    pub cols: u32,
    pub rows: u32,
    /// Environment variables (`SendEnv`); the server must `AcceptEnv` them.
    pub env: Vec<(String, String)>,
    /// Request agent forwarding for this session (keys of the target hop are served).
    pub agent_forwarding: bool,
    /// Run this command in the PTY instead of the login shell.
    pub command: Option<String>,
    /// Forward X11 connections from this session to a local display.
    pub x11: Option<X11Forward>,
}

impl Default for ShellRequest {
    fn default() -> Self {
        Self {
            term: core_model::Defaults::TERM_TYPE.to_owned(),
            cols: 80,
            rows: 24,
            env: Vec::new(),
            agent_forwarding: false,
            command: None,
            x11: None,
        }
    }
}

/// Events from a shell channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellEvent {
    /// Terminal output.
    Data(Vec<u8>),
    /// Extended data (`ext == 1` is stderr; rare with a PTY).
    ExtendedData {
        ext: u32,
        data: Vec<u8>,
    },
    ExitStatus(u32),
    ExitSignal {
        signal: String,
        core_dumped: bool,
        message: String,
    },
    /// The remote side will send no more data.
    Eof,
    /// The channel is closed; no more events follow.
    Closed,
}

/// Signals that can be sent to the remote process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Int,
    Term,
    Kill,
    Hup,
    Quit,
    Usr1,
}

impl From<Signal> for Sig {
    fn from(s: Signal) -> Self {
        match s {
            Signal::Int => Sig::INT,
            Signal::Term => Sig::TERM,
            Signal::Kill => Sig::KILL,
            Signal::Hup => Sig::HUP,
            Signal::Quit => Sig::QUIT,
            Signal::Usr1 => Sig::USR1,
        }
    }
}

fn sig_name(s: &Sig) -> String {
    match s {
        Sig::ABRT => "ABRT".into(),
        Sig::ALRM => "ALRM".into(),
        Sig::FPE => "FPE".into(),
        Sig::HUP => "HUP".into(),
        Sig::ILL => "ILL".into(),
        Sig::INT => "INT".into(),
        Sig::KILL => "KILL".into(),
        Sig::PIPE => "PIPE".into(),
        Sig::QUIT => "QUIT".into(),
        Sig::SEGV => "SEGV".into(),
        Sig::TERM => "TERM".into(),
        Sig::USR1 => "USR1".into(),
        Sig::Custom(c) => c.clone(),
    }
}

/// Write side of an interactive shell. Dropping it does not close the channel; call
/// [`Self::close`].
pub struct ShellHandle {
    write: Arc<ChannelWriteHalf<Msg>>,
    x11_refused: bool,
}

impl std::fmt::Debug for ShellHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ShellHandle")
            .field("channel", &self.write.id())
            .field("x11_refused", &self.x11_refused)
            .finish()
    }
}

impl ShellHandle {
    /// Whether X11 forwarding was requested and the server refused it (typically
    /// `X11Forwarding no` in its `sshd_config`, or no `xauth` on the server).
    #[must_use]
    pub fn x11_refused(&self) -> bool {
        self.x11_refused
    }

    /// Sends keyboard input.
    pub async fn write(&self, data: &[u8]) -> Result<(), SshError> {
        self.write.data(data).await?;
        Ok(())
    }

    /// Informs the server about a new terminal size.
    pub async fn resize(&self, cols: u32, rows: u32) -> Result<(), SshError> {
        self.write.window_change(cols, rows, 0, 0).await?;
        Ok(())
    }

    /// Sends a signal to the remote process (many servers ignore this).
    pub async fn signal(&self, signal: Signal) -> Result<(), SshError> {
        self.write.signal(signal.into()).await?;
        Ok(())
    }

    /// Sends EOF (end of input).
    pub async fn eof(&self) -> Result<(), SshError> {
        self.write.eof().await?;
        Ok(())
    }

    /// Closes the channel.
    pub async fn close(&self) -> Result<(), SshError> {
        self.write.close().await?;
        Ok(())
    }
}

/// Output of [`Connection::exec`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Exit status; `None` if the server did not report one (e.g. killed by a signal).
    pub exit_status: Option<u32>,
    pub exit_signal: Option<String>,
}

impl ExecOutput {
    /// `stdout` as (lossy) UTF-8.
    #[must_use]
    pub fn stdout_string(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    /// Whether the command exited with status 0.
    #[must_use]
    pub fn success(&self) -> bool {
        self.exit_status == Some(0)
    }
}

/// Options of [`Connection::exec_with`].
#[derive(Debug, Clone)]
pub struct ExecOptions {
    /// Maximum combined size of stdout + stderr (default 16 MiB).
    pub max_output: usize,
    /// Data written to the command's stdin (followed by EOF).
    pub stdin: Option<Vec<u8>>,
    /// Overall timeout.
    pub timeout: Option<Duration>,
    pub env: Vec<(String, String)>,
}

impl Default for ExecOptions {
    fn default() -> Self {
        Self {
            max_output: 16 * 1024 * 1024,
            stdin: None,
            timeout: None,
            env: Vec::new(),
        }
    }
}

impl Connection {
    /// Opens an interactive shell with a PTY. Events arrive on the returned receiver; it
    /// yields [`ShellEvent::Closed`] last.
    pub async fn open_shell(
        &self,
        req: ShellRequest,
    ) -> Result<(ShellHandle, mpsc::Receiver<ShellEvent>), SshError> {
        let channel = self.handle().channel_open_session().await?;
        let (mut read, write) = channel.split();
        // Until the shell runs, any error (or the caller giving up) closes the channel.
        let guard = StopOnDrop::new(write);
        let write = guard.write();
        for (k, v) in &req.env {
            write.set_env(false, k.as_str(), v.as_str()).await?;
        }
        if req.agent_forwarding {
            self.inner
                .shared
                .agent_requested
                .store(true, Ordering::SeqCst);
            write.agent_forward(false).await?;
        }
        // Replies arrive in request order, so the X11 reply comes before the shell's.
        let mut early = Vec::new();
        let mut early_bytes = 0;
        let mut x11_refused = false;
        let mut x11_registration = None;
        if let Some(x11) = req.x11 {
            let x11 = Arc::new(x11);
            write
                .request_x11(
                    true,
                    false,
                    MIT_MAGIC_COOKIE,
                    x11.fake_cookie_hex().as_str(),
                    x11.display().screen,
                )
                .await?;
            loop {
                match read.wait().await {
                    Some(ChannelMsg::Success) => {
                        x11_registration = Some(X11Registration::new(&self.inner.shared, x11));
                        break;
                    }
                    Some(ChannelMsg::Failure) => {
                        tracing::info!("the server refused X11 forwarding");
                        x11_refused = true;
                        break;
                    }
                    Some(ChannelMsg::Close) | None => {
                        return Err(SshError::Refused("the channel was closed".into()));
                    }
                    Some(msg) => keep_early(&mut early, &mut early_bytes, to_event(msg))?,
                }
            }
        }
        write
            .request_pty(false, &req.term, req.cols, req.rows, 0, 0, &[])
            .await?;
        match &req.command {
            Some(cmd) => write.exec(true, cmd.as_bytes()).await?,
            None => write.request_shell(true).await?,
        }
        // Wait for the reply to the shell/exec request, keeping early output.
        loop {
            match read.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure) => {
                    return Err(SshError::Refused(
                        "the server refused to start a shell".into(),
                    ));
                }
                Some(msg) => {
                    let closed = matches!(msg, ChannelMsg::Close);
                    keep_early(&mut early, &mut early_bytes, to_event(msg))?;
                    if closed {
                        return Err(SshError::Refused("the channel was closed".into()));
                    }
                }
                None => return Err(SshError::Refused("the channel was closed".into())),
            }
        }
        let write = guard.disarm();
        let (tx, rx) = mpsc::channel(1024);
        tokio::spawn(async move {
            // The server may open X11 channels with this cookie only while the shell runs.
            let _x11 = x11_registration;
            for e in early {
                if tx.send(e).await.is_err() {
                    return;
                }
            }
            loop {
                let Some(msg) = read.wait().await else {
                    let _ = tx.send(ShellEvent::Closed).await;
                    return;
                };
                let closed = matches!(msg, ChannelMsg::Close);
                if let Some(e) = to_event(msg)
                    && tx.send(e).await.is_err()
                {
                    return;
                }
                if closed {
                    return;
                }
            }
        });
        Ok((ShellHandle { write, x11_refused }, rx))
    }

    /// Runs a command (no PTY) and collects its output (max 16 MiB).
    pub async fn exec(&self, cmd: &str) -> Result<ExecOutput, SshError> {
        self.exec_with(cmd, ExecOptions::default()).await
    }

    /// Runs a command with options.
    pub async fn exec_with(&self, cmd: &str, opts: ExecOptions) -> Result<ExecOutput, SshError> {
        let fut = self.exec_inner(cmd, &opts);
        match opts.timeout {
            Some(t) => tokio::time::timeout(t, fut)
                .await
                .map_err(|_| SshError::Timeout(t))?,
            None => fut.await,
        }
    }

    async fn exec_inner(&self, cmd: &str, opts: &ExecOptions) -> Result<ExecOutput, SshError> {
        let channel = self.handle().channel_open_session().await?;
        let (mut read, write) = channel.split();
        // Closes the channel on every early return, and when `exec_with` times out and drops
        // this future, so the command does not keep running and holding a session slot.
        let guard = StopOnDrop::new(write);
        let write = guard.write();
        for (k, v) in &opts.env {
            write.set_env(false, k.as_str(), v.as_str()).await?;
        }
        write.exec(true, cmd.as_bytes()).await?;
        let mut out = ExecOutput::default();
        let mut started = false;
        let mut stdin = opts.stdin.as_deref();
        // stdin is written while the output is read: a command that answers before it read
        // all its input must not fill the channel's buffer, which would stall the whole
        // connection (and with it the window adjustments the write waits for).
        let mut writing: Option<StdinWrite<'_>> = None;
        loop {
            let msg = tokio::select! {
                msg = read.wait() => msg,
                res = async {
                    match writing.as_mut() {
                        Some(w) => w.await,
                        None => std::future::pending().await,
                    }
                }, if writing.is_some() => {
                    writing = None;
                    res?;
                    continue;
                }
            };
            let Some(msg) = msg else {
                break;
            };
            match msg {
                ChannelMsg::Success if !started => {
                    started = true;
                    if let Some(data) = stdin.take() {
                        writing = Some(Box::pin(async move {
                            write.data(data).await?;
                            write.eof().await
                        }));
                    }
                }
                ChannelMsg::Failure if !started => {
                    return Err(SshError::Refused(
                        "the server refused to execute the command".into(),
                    ));
                }
                ChannelMsg::Data { data } => {
                    if out.stdout.len() + out.stderr.len() + data.len() > opts.max_output {
                        return Err(SshError::OutputLimit(opts.max_output));
                    }
                    out.stdout.extend_from_slice(&data);
                }
                ChannelMsg::ExtendedData { data, .. } => {
                    if out.stdout.len() + out.stderr.len() + data.len() > opts.max_output {
                        return Err(SshError::OutputLimit(opts.max_output));
                    }
                    out.stderr.extend_from_slice(&data);
                }
                ChannelMsg::ExitStatus { exit_status } => out.exit_status = Some(exit_status),
                ChannelMsg::ExitSignal { signal_name, .. } => {
                    out.exit_signal = Some(sig_name(&signal_name));
                }
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        drop(writing);
        guard.disarm();
        Ok(out)
    }
}

/// Writing a command's stdin (followed by EOF), concurrently with reading its output.
type StdinWrite<'a> = std::pin::Pin<Box<dyn Future<Output = Result<(), russh::Error>> + Send + 'a>>;

/// Owns a channel's write half until the channel is known to be in use: dropped while armed,
/// it sends the command `SIGTERM` and closes the channel. A plain [`russh::Channel`] sends
/// nothing when dropped, so a channel abandoned on an error or a timeout would stay open on
/// the server (with its command running) until the connection ends.
struct StopOnDrop {
    write: Arc<ChannelWriteHalf<Msg>>,
    armed: bool,
}

impl StopOnDrop {
    fn new(write: ChannelWriteHalf<Msg>) -> Self {
        Self {
            write: Arc::new(write),
            armed: true,
        }
    }

    fn write(&self) -> &Arc<ChannelWriteHalf<Msg>> {
        &self.write
    }

    /// Keeps the channel open: the caller now owns it.
    fn disarm(mut self) -> Arc<ChannelWriteHalf<Msg>> {
        self.armed = false;
        self.write.clone()
    }
}

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        if self.armed
            && let Ok(rt) = tokio::runtime::Handle::try_current()
        {
            rt.spawn(stop(self.write.clone()));
        }
    }
}

/// Stops the command (`SIGTERM`, which servers may ignore) and closes the channel. Both are
/// ignored by russh for a channel that is already closed.
async fn stop(write: Arc<ChannelWriteHalf<Msg>>) {
    let _ = write.signal(Sig::TERM).await;
    let _ = write.close().await;
}

/// An X11 forward the server may open channels for, registered while its shell runs.
struct X11Registration {
    shared: Arc<Shared>,
    forward: Arc<X11Forward>,
}

impl X11Registration {
    fn new(shared: &Arc<Shared>, forward: Arc<X11Forward>) -> Self {
        if let Ok(mut f) = shared.x11.lock() {
            f.push(forward.clone());
        }
        Self {
            shared: shared.clone(),
            forward,
        }
    }
}

impl Drop for X11Registration {
    fn drop(&mut self) {
        if let Ok(mut f) = self.shared.x11.lock() {
            f.retain(|x| !Arc::ptr_eq(x, &self.forward));
        }
    }
}

/// A command started with [`Connection::exec_events`]: its output, stderr and exit status as
/// they arrive (the same events as a shell's).
///
/// [`Self::kill`] (or dropping it before the command ended) sends the command `SIGTERM` and
/// closes the channel, so a command that is no longer wanted stops on the server.
pub struct ExecEvents {
    /// `None` once the channel closed.
    read: Option<ChannelReadHalf>,
    /// Stops the command when this is dropped while the channel is open.
    stop: Option<StopOnDrop>,
    /// Writes stdin in the background, so that output is read while it is sent.
    stdin: Option<tokio::task::JoinHandle<()>>,
    early: std::collections::VecDeque<ShellEvent>,
}

impl std::fmt::Debug for ExecEvents {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExecEvents")
            .field("open", &self.read.is_some())
            .finish_non_exhaustive()
    }
}

impl ExecEvents {
    /// The next event; `None` once the channel closed ([`ShellEvent::Closed`] comes last).
    /// Cancel-safe: no event is lost when the future is dropped before it resolves.
    pub async fn next(&mut self) -> Option<ShellEvent> {
        if let Some(e) = self.early.pop_front() {
            return Some(e);
        }
        loop {
            let msg = self.read.as_mut()?.wait().await;
            let Some(msg) = msg else {
                self.finished();
                return None;
            };
            if matches!(msg, ChannelMsg::Close) {
                self.finished();
            }
            if let Some(e) = to_event(msg) {
                return Some(e);
            }
        }
    }

    /// The channel closed: nothing is left to stop.
    fn finished(&mut self) {
        self.read = None;
        if let Some(stop) = self.stop.take() {
            stop.disarm();
        }
        if let Some(stdin) = self.stdin.take() {
            stdin.abort();
        }
    }

    /// Stops the command (`SIGTERM`, which servers may ignore) and closes the channel.
    pub async fn kill(mut self) {
        if let Some(stdin) = self.stdin.take() {
            stdin.abort();
        }
        if let Some(guard) = self.stop.take() {
            stop(guard.disarm()).await;
        }
    }
}

impl Drop for ExecEvents {
    fn drop(&mut self) {
        // `stop` sends SIGTERM and closes the channel by itself.
        if let Some(stdin) = self.stdin.take() {
            stdin.abort();
        }
    }
}

impl Connection {
    /// Starts `cmd` (no PTY) and returns its events as they arrive; `stdin` (followed by EOF)
    /// is written to it in the background meanwhile. Fails if the server refuses to run the
    /// command.
    pub async fn exec_events(
        &self,
        cmd: &str,
        stdin: Option<&[u8]>,
    ) -> Result<ExecEvents, SshError> {
        let channel = self.handle().channel_open_session().await?;
        let (mut read, write) = channel.split();
        let guard = StopOnDrop::new(write);
        guard.write().exec(true, cmd.as_bytes()).await?;
        let mut early = std::collections::VecDeque::new();
        let mut early_bytes = 0;
        loop {
            match read.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure) => {
                    return Err(SshError::Refused(
                        "the server refused to execute the command".into(),
                    ));
                }
                Some(ChannelMsg::Close) | None => {
                    guard.disarm();
                    return Err(SshError::Refused("the channel was closed".into()));
                }
                Some(msg) => keep_early(&mut early, &mut early_bytes, to_event(msg))?,
            }
        }
        // Written while the caller reads the output: writing everything first would stall the
        // connection once the command's unread output filled the channel's buffer.
        let stdin = stdin.map(|data| {
            let write = guard.write().clone();
            let data = data.to_vec();
            tokio::spawn(async move {
                let res = async {
                    write.data(data.as_slice()).await?;
                    write.eof().await
                }
                .await;
                if let Err(e) = res {
                    tracing::debug!(error = %e, "writing a command's stdin failed");
                }
            })
        });
        Ok(ExecEvents {
            read: Some(read),
            stop: Some(guard),
            stdin,
            early,
        })
    }
}

/// Maximum stderr kept by an [`ExecStream`] (diagnostics only).
const MAX_STDERR: usize = 64 * 1024;
/// Buffer between the channel and the [`ExecStream`] in each direction.
const STREAM_BUFFER: usize = 256 * 1024;

#[derive(Debug, Default)]
struct ExecDiagnostics {
    stderr: Vec<u8>,
    exit_status: Option<u32>,
}

/// A command started with [`Connection::exec_stream`]: its stdin and stdout as one
/// bidirectional byte stream (for protocols spoken over SSH, e.g. `git-upload-pack`).
///
/// Shutting down the write side sends EOF to the command; reading returns EOF once the
/// command closed its output. stderr is collected separately (bounded) for diagnostics.
/// Dropping the stream sends the command `SIGTERM` and closes the channel.
pub struct ExecStream {
    io: tokio::io::DuplexStream,
    diagnostics: Diagnostics,
    _stop: StopOnDrop,
}

impl std::fmt::Debug for ExecStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExecStream").finish_non_exhaustive()
    }
}

type Diagnostics = std::sync::Arc<std::sync::Mutex<ExecDiagnostics>>;

/// Locks the diagnostics, ignoring poisoning (they are plain data).
fn lock(d: &Diagnostics) -> std::sync::MutexGuard<'_, ExecDiagnostics> {
    d.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl ExecDiagnostics {
    fn stderr(&mut self, data: &[u8]) {
        let room = MAX_STDERR.saturating_sub(self.stderr.len());
        self.stderr.extend_from_slice(&data[..data.len().min(room)]);
    }
}

impl ExecStream {
    /// What the command wrote to stderr so far (lossy UTF-8, at most 64 KiB).
    #[must_use]
    pub fn stderr(&self) -> String {
        String::from_utf8_lossy(&lock(&self.diagnostics).stderr).into_owned()
    }

    /// Returns a function reading the current stderr, usable after the stream was moved.
    pub fn stderr_reader(&self) -> impl Fn() -> String + Send + Sync + 'static {
        let d = self.diagnostics.clone();
        move || String::from_utf8_lossy(&lock(&d).stderr).into_owned()
    }

    /// The exit status, once the server reported it.
    #[must_use]
    pub fn exit_status(&self) -> Option<u32> {
        lock(&self.diagnostics).exit_status
    }
}

impl tokio::io::AsyncRead for ExecStream {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().io).poll_read(cx, buf)
    }
}

impl tokio::io::AsyncWrite for ExecStream {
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

impl Connection {
    /// Starts `cmd` (no PTY) and returns its stdin/stdout as a byte stream. Fails if the
    /// server refuses to run the command. The channel closes when both sides are done or the
    /// stream is dropped.
    pub async fn exec_stream(&self, cmd: &str) -> Result<ExecStream, SshError> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let channel = self.handle().channel_open_session().await?;
        let (mut read, write) = channel.split();
        let guard = StopOnDrop::new(write);
        guard.write().exec(true, cmd.as_bytes()).await?;
        let diagnostics = Diagnostics::default();
        let (local, remote) = tokio::io::duplex(STREAM_BUFFER);
        let (mut from_app, mut to_app) = tokio::io::split(remote);
        // Wait for the reply to the exec request, keeping any early output.
        let mut early = Vec::new();
        loop {
            match read.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure) => {
                    return Err(SshError::Refused(
                        "the server refused to execute the command".into(),
                    ));
                }
                Some(ChannelMsg::Data { data }) => {
                    if early.len() + data.len() > MAX_EARLY {
                        return Err(too_much_early());
                    }
                    early.extend_from_slice(&data);
                }
                Some(ChannelMsg::ExtendedData { data, .. }) => lock(&diagnostics).stderr(&data),
                Some(ChannelMsg::Close) | None => {
                    guard.disarm();
                    return Err(SshError::Refused("the channel was closed".into()));
                }
                Some(_) => {}
            }
        }
        // App → channel: the stream's writes become stdin; shutdown becomes EOF.
        let write = guard.write().clone();
        let writer = tokio::spawn(async move {
            let mut buf = vec![0u8; 32 * 1024];
            loop {
                match from_app.read(&mut buf).await {
                    Ok(0) | Err(_) => {
                        let _ = write.eof().await;
                        break;
                    }
                    Ok(n) => {
                        if write.data(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });
        // Channel → app: stdout into the stream, stderr and exit status into diagnostics.
        let diag = diagnostics.clone();
        tokio::spawn(async move {
            if to_app.write_all(&early).await.is_ok() {
                while let Some(msg) = read.wait().await {
                    match msg {
                        ChannelMsg::Data { data } => {
                            if to_app.write_all(&data).await.is_err() {
                                break;
                            }
                        }
                        ChannelMsg::ExtendedData { data, .. } => lock(&diag).stderr(&data),
                        ChannelMsg::ExitStatus { exit_status } => {
                            lock(&diag).exit_status = Some(exit_status);
                        }
                        ChannelMsg::Eof => {
                            let _ = to_app.shutdown().await;
                        }
                        ChannelMsg::Close => break,
                        _ => {}
                    }
                }
            }
            let _ = to_app.shutdown().await;
            // The channel is gone: a write waiting for window space would wait forever.
            writer.abort();
        });
        Ok(ExecStream {
            io: local,
            diagnostics,
            _stop: guard,
        })
    }
}

/// The most output kept from a channel before the server answers the request to start it:
/// a server that keeps sending without answering cannot use up the memory.
const MAX_EARLY: usize = 1024 * 1024;

fn too_much_early() -> SshError {
    SshError::Refused("the server sent too much output before it started the command".into())
}

/// Keeps `event`, received before the server answered, unless that is too much.
fn keep_early(
    early: &mut impl Extend<ShellEvent>,
    bytes: &mut usize,
    event: Option<ShellEvent>,
) -> Result<(), SshError> {
    let Some(event) = event else {
        return Ok(());
    };
    *bytes += match &event {
        ShellEvent::Data(d) | ShellEvent::ExtendedData { data: d, .. } => d.len(),
        _ => 64,
    };
    if *bytes > MAX_EARLY {
        return Err(too_much_early());
    }
    early.extend(Some(event));
    Ok(())
}

fn to_event(msg: ChannelMsg) -> Option<ShellEvent> {
    Some(match msg {
        ChannelMsg::Data { data } => ShellEvent::Data(data.to_vec()),
        ChannelMsg::ExtendedData { data, ext } => ShellEvent::ExtendedData {
            ext,
            data: data.to_vec(),
        },
        ChannelMsg::ExitStatus { exit_status } => ShellEvent::ExitStatus(exit_status),
        ChannelMsg::ExitSignal {
            signal_name,
            core_dumped,
            error_message,
            ..
        } => ShellEvent::ExitSignal {
            signal: sig_name(&signal_name),
            core_dumped,
            message: error_message,
        },
        ChannelMsg::Eof => ShellEvent::Eof,
        ChannelMsg::Close => ShellEvent::Closed,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn x11_forwards_are_registered_while_their_shell_runs() {
        let shared = Arc::new(Shared::default());
        let display = crate::x11::X11Display::parse(":0").expect("display");
        let forward = |d| Arc::new(X11Forward::with_cookie(d, None).expect("forward"));
        let a = X11Registration::new(&shared, forward(display.clone()));
        let b = X11Registration::new(&shared, forward(display));
        assert_eq!(shared.x11.lock().expect("lock").len(), 2);
        drop(a);
        let left = shared.x11.lock().expect("lock").clone();
        assert_eq!(left.len(), 1);
        assert!(Arc::ptr_eq(&left[0], &b.forward));
        drop(b);
        assert!(shared.x11.lock().expect("lock").is_empty());
    }

    #[test]
    fn early_output_is_capped() {
        let mut early = Vec::new();
        let mut bytes = 0;
        let chunk = || Some(ShellEvent::Data(vec![0; 64 * 1024]));
        for _ in 0..16 {
            assert!(keep_early(&mut early, &mut bytes, chunk()).is_ok());
        }
        assert!(keep_early(&mut early, &mut bytes, None).is_ok());
        assert!(matches!(
            keep_early(&mut early, &mut bytes, chunk()),
            Err(SshError::Refused(_))
        ));
        assert_eq!(early.len(), 16);
    }
}
