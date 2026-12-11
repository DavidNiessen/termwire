// SPDX-License-Identifier: GPL-3.0-or-later
//! `termwire session-host`: the process that keeps local terminals running (see the
//! `session-host` crate). Started by the app, detached from it; one per build and user, held by
//! a lock file; exits by itself once it has had no terminals for a while.

use super::endpoint;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Without terminals and without the app connected, the host exits after this long…
const IDLE_EXIT: Duration = Duration::from_secs(15);
/// …and without terminals, even with the app connected, after this long.
const EMPTY_EXIT: Duration = Duration::from_mins(5);
/// The log is started afresh past this size (the previous one is kept as `host.log.old`).
const MAX_LOG: u64 = 1024 * 1024;

/// Runs the host; returns the process exit code.
pub fn run() -> i32 {
    // Its own session: no terminal the app was started from reaches it. (It fails, harmlessly,
    // where the host already leads a process group of its own.)
    #[cfg(unix)]
    let _ = rustix::process::setsid();
    let Some(data_dir) = crate::agent::endpoint::default_data_dir() else {
        return 1;
    };
    let dir = endpoint::host_dir(&data_dir);
    if std::fs::create_dir_all(&dir).is_err() {
        return 1;
    }
    Logger::install(&dir);
    let tag = endpoint::tag();
    // One host per build: whoever holds the lock is it.
    let lock = match std::fs::File::create(dir.join(format!("{tag}.lock"))) {
        Ok(f) => f,
        Err(e) => {
            log::error!("could not create the lock file: {e}");
            return 1;
        }
    };
    if lock.try_lock().is_err() {
        log::info!("a session host of {tag} runs already");
        return 0;
    }
    let Ok(rt) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("session-host")
        .enable_all()
        .build()
    else {
        return 1;
    };
    log::info!("session host {tag} started ({})", std::process::id());
    let code = rt.block_on(async {
        match serve(&data_dir, &tag).await {
            Ok(()) => 0,
            Err(e) => {
                log::error!("the session host stopped: {e}");
                1
            }
        }
    });
    rt.shutdown_timeout(Duration::from_secs(1));
    drop(lock);
    code
}

fn config(data_dir: &Path) -> session_host::HostConfig {
    let data_dir = data_dir.to_owned();
    session_host::HostConfig {
        build: env!("CARGO_PKG_VERSION").to_owned(),
        token: Box::new(move || endpoint::read_token(&data_dir).ok()),
        is_running: crate::sessions::process_tree::is_running,
        is_ancestor: crate::sessions::process_tree::is_ancestor,
        idle_exit: IDLE_EXIT,
        empty_exit: EMPTY_EXIT,
    }
}

#[cfg(unix)]
async fn serve(data_dir: &Path, tag: &str) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    // Clients need a token before anything else; made here too in case no app made it yet.
    endpoint::load_or_create_token(data_dir)?;
    let dir = endpoint::socket_dir(data_dir);
    endpoint::prepare_socket_dir(&dir)?;
    let path = dir.join(format!("{tag}.sock"));
    // A socket left by a host that crashed (this one holds the lock, so no other serves it).
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    let listener = SocketListener {
        listener,
        uid: crate::agent::endpoint::current_uid(),
        path,
    };
    session_host::serve(listener, config(data_dir)).await
}

/// The host's socket; removed when the host exits.
#[cfg(unix)]
struct SocketListener {
    listener: tokio::net::UnixListener,
    uid: u32,
    path: PathBuf,
}

#[cfg(unix)]
impl session_host::Listener for SocketListener {
    type Stream = tokio::net::UnixStream;

    async fn accept(&mut self) -> std::io::Result<Self::Stream> {
        loop {
            let (stream, _) = self.listener.accept().await?;
            // On top of the directory's and the socket's modes and the token: same user.
            match stream.peer_cred() {
                Ok(c) if c.uid() == self.uid => return Ok(stream),
                _ => log::warn!("refused a connection from another user"),
            }
        }
    }
}

#[cfg(unix)]
impl Drop for SocketListener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(windows)]
async fn serve(data_dir: &Path, tag: &str) -> std::io::Result<()> {
    use tokio::net::windows::named_pipe::ServerOptions;
    endpoint::load_or_create_token(data_dir)?;
    let endpoint::Endpoint::Pipe(name) = endpoint::endpoint(data_dir, tag)?;
    // Only the current user (and SYSTEM) may open the pipe. `first_pipe_instance` fails if
    // someone else already owns the name; remote clients are rejected.
    let mut security = crate::agent::win_security::PipeSecurity::current_user()?;
    let next = security.create(
        ServerOptions::new()
            .first_pipe_instance(true)
            .reject_remote_clients(true),
        &name,
    )?;
    let listener = PipeListener {
        security,
        name,
        next,
    };
    session_host::serve(listener, config(data_dir)).await
}

#[cfg(windows)]
struct PipeListener {
    security: crate::agent::win_security::PipeSecurity,
    name: String,
    next: tokio::net::windows::named_pipe::NamedPipeServer,
}

#[cfg(windows)]
impl session_host::Listener for PipeListener {
    type Stream = tokio::net::windows::named_pipe::NamedPipeServer;

    async fn accept(&mut self) -> std::io::Result<Self::Stream> {
        use std::os::windows::io::AsRawHandle as _;
        use tokio::net::windows::named_pipe::ServerOptions;
        loop {
            self.next.connect().await?;
            let fresh = self
                .security
                .create(ServerOptions::new().reject_remote_clients(true), &self.name)?;
            let client = std::mem::replace(&mut self.next, fresh);
            // On top of the pipe's DACL and the token: same user.
            match crate::agent::win_security::client_is_current_user(client.as_raw_handle()) {
                Ok(true) => return Ok(client),
                _ => log::warn!("refused a connection from another user"),
            }
        }
    }
}

#[cfg(not(any(unix, windows)))]
async fn serve(_data_dir: &Path, _tag: &str) -> std::io::Result<()> {
    Err(std::io::Error::other("not supported on this platform"))
}

/// A small log of the host's own (`session-host/host.log`): when it started and stopped,
/// sessions coming and going, refused connections. Never what the terminals show or get.
struct Logger {
    file: parking_lot::Mutex<std::fs::File>,
}

impl Logger {
    fn install(dir: &Path) {
        let path = dir.join("host.log");
        if std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_LOG) {
            let _ = std::fs::rename(&path, dir.join("host.log.old"));
        }
        let Ok(file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        else {
            return;
        };
        let logger = Box::leak(Box::new(Self {
            file: parking_lot::Mutex::new(file),
        }));
        if log::set_logger(logger).is_ok() {
            log::set_max_level(log::LevelFilter::Info);
        }
    }
}

impl log::Log for Logger {
    fn enabled(&self, m: &log::Metadata<'_>) -> bool {
        m.level() <= log::Level::Info
    }

    fn log(&self, record: &log::Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let _ = writeln!(
            self.file.lock(),
            "{secs} {} [{}] {}",
            record.level(),
            std::process::id(),
            record.args()
        );
    }

    fn flush(&self) {
        let _ = self.file.lock().flush();
    }
}
