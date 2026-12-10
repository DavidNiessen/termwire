// SPDX-License-Identifier: GPL-3.0-or-later
//! Programs run on this device.

use super::{Event, Events, EventsInner, Exec, ExecError, ExecOptions, Output, Stream};
use async_trait::async_trait;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};

/// Most stderr a [`Stream`] keeps (diagnostics only).
const MAX_STDERR: usize = 64 * 1024;
/// Events buffered before the program has to wait for the reader.
const EVENT_BUFFER: usize = 64;

/// Programs run on this device, found in a list of directories (the login shell's `PATH` and
/// the usual install directories: an app started from the Dock or a launcher has a short
/// `PATH`) and started with an environment the caller chooses (the login shell's, so that
/// `docker` finds its credential helpers and `kubectl` its authentication plugins).
#[derive(Debug, Clone, Default)]
pub struct LocalExec {
    env: Vec<(String, String)>,
    path: Vec<PathBuf>,
}

impl LocalExec {
    /// Programs found in `path` (this process's `PATH` when empty), started with `env` on top
    /// of this process's environment. `PATH` is set to `path`.
    #[must_use]
    pub fn new(env: Vec<(String, String)>, path: Vec<PathBuf>) -> Self {
        let path = if path.is_empty() {
            std::env::var_os("PATH")
                .map(|p| std::env::split_paths(&p).collect())
                .unwrap_or_default()
        } else {
            path
        };
        Self { env, path }
    }

    /// Where the program `name` is: an absolute path as it is, a bare name looked up in the
    /// directories (on Windows only `.exe` and `.com` files: batch files would read their
    /// arguments as commands). Relative paths are never looked up.
    #[must_use]
    pub fn resolve(&self, name: &str) -> Option<PathBuf> {
        let p = Path::new(name);
        if p.is_absolute() {
            return is_program(p).then(|| p.to_path_buf());
        }
        if name.is_empty() || name.contains(['/', '\\']) {
            return None;
        }
        self.path.iter().find_map(|dir| {
            if cfg!(windows) {
                ["exe", "com"]
                    .iter()
                    .map(|ext| dir.join(format!("{name}.{ext}")))
                    .find(|c| is_program(c))
            } else {
                let c = dir.join(name);
                is_program(&c).then_some(c)
            }
        })
    }

    /// The variables a program started here gets on top of this process's environment, `PATH`
    /// included: for programs started in another way (in a pseudo terminal).
    #[must_use]
    pub fn vars(&self) -> Vec<(String, String)> {
        let mut vars: Vec<_> = self
            .env
            .iter()
            .filter(|(k, _)| !k.eq_ignore_ascii_case("PATH"))
            .cloned()
            .collect();
        if let Ok(path) = std::env::join_paths(&self.path) {
            vars.push(("PATH".to_owned(), path.to_string_lossy().into_owned()));
        }
        vars
    }

    fn command(&self, argv: &[String]) -> Result<Command, ExecError> {
        let Some((name, args)) = argv.split_first() else {
            return Err(ExecError::Io("no program to run".into()));
        };
        if argv.iter().any(|a| a.contains('\0')) {
            return Err(ExecError::Io("an argument contains a NUL byte".into()));
        }
        let program = self
            .resolve(name)
            .ok_or_else(|| ExecError::NotFound(name.clone()))?;
        let mut cmd = Command::new(program);
        cmd.args(args)
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .kill_on_drop(true);
        if let Ok(path) = std::env::join_paths(&self.path) {
            cmd.env("PATH", path);
        }
        #[cfg(windows)]
        {
            // No console window flashes up for programs started in the background.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        Ok(cmd)
    }
}

#[cfg(unix)]
fn is_program(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_program(p: &Path) -> bool {
    p.is_file()
}

fn io_error(e: &std::io::Error) -> ExecError {
    ExecError::Io(e.to_string())
}

fn spawn(mut cmd: Command, name: &str) -> Result<Child, ExecError> {
    cmd.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ExecError::NotFound(name.to_owned()),
        std::io::ErrorKind::PermissionDenied => ExecError::Refused(format!("{name}: {e}")),
        _ => io_error(&e),
    })
}

/// How a program ended, as an SSH server reports it.
fn exit_of(status: std::process::ExitStatus) -> (Option<u32>, Option<String>) {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(sig) = status.signal() {
            return (None, Some(sig.to_string()));
        }
    }
    (status.code().map(|c| c as u32), None)
}

/// Reads `r` to the end, counting what it read against `total`; fails past `max`.
async fn collect(
    mut r: impl AsyncRead + Unpin,
    total: &AtomicUsize,
    max: usize,
) -> Result<Vec<u8>, ExecError> {
    let mut out = Vec::new();
    let mut chunk = vec![0u8; 16 * 1024];
    loop {
        let n = r.read(&mut chunk).await.map_err(|e| io_error(&e))?;
        if n == 0 {
            return Ok(out);
        }
        if total.fetch_add(n, Ordering::Relaxed) + n > max {
            return Err(ExecError::OutputLimit(max));
        }
        out.extend_from_slice(&chunk[..n]);
    }
}

/// Writes `data` to the program and closes its stdin. A program that exits without reading
/// all of it is not an error.
async fn feed(stdin: Option<ChildStdin>, data: Option<Vec<u8>>) {
    if let (Some(mut stdin), Some(data)) = (stdin, data) {
        let _ = stdin.write_all(&data).await;
        let _ = stdin.shutdown().await;
    }
}

#[async_trait]
impl Exec for LocalExec {
    fn key(&self) -> String {
        "local".to_owned()
    }

    async fn output(&self, argv: &[String], opts: ExecOptions) -> Result<Output, ExecError> {
        let mut cmd = self.command(argv)?;
        cmd.envs(opts.env.iter().map(|(k, v)| (k, v)))
            .stdin(if opts.stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = spawn(cmd, &argv[0])?;
        let (stdin, stdout, stderr) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let (Some(stdout), Some(stderr)) = (stdout, stderr) else {
            return Err(ExecError::Io("the program's output is not readable".into()));
        };
        let total = AtomicUsize::new(0);
        let max = opts.max_output;
        let run = async {
            let ((), out, err) = tokio::join!(
                feed(stdin, opts.stdin),
                collect(stdout, &total, max),
                collect(stderr, &total, max),
            );
            let (out, err) = (out?, err?);
            let status = child.wait().await.map_err(|e| io_error(&e))?;
            let (exit_status, exit_signal) = exit_of(status);
            Ok(Output {
                stdout: out,
                stderr: err,
                exit_status,
                exit_signal,
            })
        };
        let result = match opts.timeout {
            Some(t) => tokio::time::timeout(t, run)
                .await
                .unwrap_or(Err(ExecError::Timeout(t))),
            None => run.await,
        };
        // Whatever went wrong, the program does not outlive the call.
        if result.is_err() {
            let _ = child.start_kill();
        }
        result
    }

    async fn events(&self, argv: &[String], stdin: Option<&[u8]>) -> Result<Events, ExecError> {
        let mut cmd = self.command(argv)?;
        cmd.stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        let mut child = spawn(cmd, &argv[0])?;
        let input = child.stdin.take();
        let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
            return Err(ExecError::Io("the program's output is not readable".into()));
        };
        let (tx, rx) = mpsc::channel(EVENT_BUFFER);
        let (kill_tx, kill_rx) = oneshot::channel::<()>();
        let data = stdin.map(<[u8]>::to_vec);
        tokio::spawn(async move {
            let pump = |mut r: Box<dyn AsyncRead + Send + Unpin>, err: bool| {
                let tx = tx.clone();
                async move {
                    let mut chunk = vec![0u8; 16 * 1024];
                    loop {
                        match r.read(&mut chunk).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let d = chunk[..n].to_vec();
                                let ev = if err {
                                    Event::ExtendedData { ext: 1, data: d }
                                } else {
                                    Event::Data(d)
                                };
                                if tx.send(ev).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
            };
            let run = async {
                tokio::join!(
                    feed(input, data),
                    pump(Box::new(stdout), false),
                    pump(Box::new(stderr), true),
                );
                child.wait().await
            };
            tokio::select! {
                status = run => {
                    if let Ok(status) = status {
                        let (code, signal) = exit_of(status);
                        if let Some(code) = code {
                            let _ = tx.send(Event::ExitStatus(code)).await;
                        }
                        if let Some(signal) = signal {
                            let _ = tx.send(Event::ExitSignal {
                                signal,
                                core_dumped: false,
                                message: String::new(),
                            }).await;
                        }
                    }
                }
                // Asked to stop, or nobody listens any more.
                _ = kill_rx => {
                    let _ = child.kill().await;
                }
            }
            let _ = tx.send(Event::Closed).await;
        });
        Ok(Events(EventsInner::Local(LocalEvents {
            rx,
            kill: Some(kill_tx),
        })))
    }

    async fn stream(&self, argv: &[String]) -> Result<Stream, ExecError> {
        let mut cmd = self.command(argv)?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = spawn(cmd, &argv[0])?;
        let (Some(stdin), Some(stdout), Some(mut stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(ExecError::Io("the program's pipes are not open".into()));
        };
        let kept = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = kept.clone();
        tokio::spawn(async move {
            let mut chunk = vec![0u8; 8 * 1024];
            while let Ok(n) = stderr.read(&mut chunk).await {
                if n == 0 {
                    break;
                }
                let mut kept = sink
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let room = MAX_STDERR.saturating_sub(kept.len());
                kept.extend_from_slice(&chunk[..n.min(room)]);
            }
        });
        Ok(Stream {
            io: Box::new(ChildIo {
                stdout,
                stdin: Some(stdin),
                _child: child,
            }),
            stderr: Arc::new(move || {
                let kept = kept
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                String::from_utf8_lossy(&kept).into_owned()
            }),
        })
    }
}

/// The events of a program on this device.
pub(super) struct LocalEvents {
    rx: mpsc::Receiver<Event>,
    /// Sending (or dropping it) stops the program.
    kill: Option<oneshot::Sender<()>>,
}

impl LocalEvents {
    pub(super) async fn next(&mut self) -> Option<Event> {
        self.rx.recv().await
    }

    pub(super) async fn kill(mut self) {
        if let Some(kill) = self.kill.take() {
            let _ = kill.send(());
        }
        // Wait until it is gone.
        while let Some(ev) = self.rx.recv().await {
            if matches!(ev, Event::Closed) {
                break;
            }
        }
    }
}

/// A child's stdout and stdin as one stream; stopping the program when dropped.
struct ChildIo {
    stdout: ChildStdout,
    /// `None` once shut down: dropping it closes the program's stdin.
    stdin: Option<ChildStdin>,
    _child: Child,
}

impl AsyncRead for ChildIo {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().stdout).poll_read(cx, buf)
    }
}

fn closed() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::BrokenPipe, "stdin is closed")
}

impl AsyncWrite for ChildIo {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut().stdin.as_mut() {
            Some(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            None => std::task::Poll::Ready(Err(closed())),
        }
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut().stdin.as_mut() {
            Some(s) => std::pin::Pin::new(s).poll_flush(cx),
            None => std::task::Poll::Ready(Ok(())),
        }
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if let Some(s) = this.stdin.as_mut() {
            std::task::ready!(std::pin::Pin::new(s).poll_flush(cx))?;
        }
        this.stdin = None;
        std::task::Poll::Ready(Ok(()))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::exec::argv;
    use std::time::Duration;

    fn local() -> LocalExec {
        LocalExec::new(Vec::new(), Vec::new())
    }

    #[test]
    fn hands_on_its_path_with_the_variables() {
        let dirs = vec![PathBuf::from("/opt/a/bin"), PathBuf::from("/usr/bin")];
        let l = LocalExec::new(
            vec![
                ("KUBECONFIG".into(), "/k".into()),
                ("PATH".into(), "/short".into()),
            ],
            dirs.clone(),
        );
        let vars = l.vars();
        assert!(vars.contains(&("KUBECONFIG".into(), "/k".into())));
        let path: Vec<_> = vars.iter().filter(|(k, _)| k == "PATH").collect();
        assert_eq!(path.len(), 1);
        let joined = std::env::join_paths(&dirs).expect("join");
        assert_eq!(path[0].1, joined.to_string_lossy());
    }

    #[tokio::test]
    async fn collects_output_and_status() {
        let out = local()
            .output(
                &argv(&["sh", "-c", "printf out; printf err >&2; exit 3"]),
                ExecOptions::default(),
            )
            .await
            .expect("runs");
        assert_eq!(out.stdout, b"out");
        assert_eq!(out.stderr, b"err");
        assert_eq!(out.exit_status, Some(3));
    }

    #[tokio::test]
    async fn feeds_stdin() {
        let opts = ExecOptions {
            stdin: Some(b"echo from-stdin\n".to_vec()),
            ..ExecOptions::default()
        };
        let out = local()
            .output(&argv(&["sh", "-s"]), opts)
            .await
            .expect("runs");
        assert_eq!(out.stdout, b"from-stdin\n");
        assert!(out.success());
    }

    #[tokio::test]
    async fn sets_the_environment() {
        let exec = LocalExec::new(vec![("TW_TEST".into(), "yes".into())], Vec::new());
        let out = exec
            .output(
                &argv(&["sh", "-c", "printf %s \"$TW_TEST\""]),
                ExecOptions::default(),
            )
            .await
            .expect("runs");
        assert_eq!(out.stdout, b"yes");
    }

    #[tokio::test]
    async fn stops_at_the_output_limit() {
        let opts = ExecOptions {
            max_output: 1000,
            ..ExecOptions::default()
        };
        let e = local()
            .output(&argv(&["sh", "-c", "yes | head -c 100000"]), opts)
            .await
            .expect_err("too much");
        assert!(matches!(e, ExecError::OutputLimit(1000)));
    }

    #[tokio::test]
    async fn times_out() {
        let opts = ExecOptions {
            timeout: Some(Duration::from_millis(200)),
            ..ExecOptions::default()
        };
        let e = local()
            .output(&argv(&["sleep", "30"]), opts)
            .await
            .expect_err("too slow");
        assert!(matches!(e, ExecError::Timeout(_)));
    }

    #[tokio::test]
    async fn reports_missing_programs() {
        let e = local()
            .output(&argv(&["termwire-no-such-program"]), ExecOptions::default())
            .await
            .expect_err("missing");
        assert!(matches!(e, ExecError::NotFound(n) if n == "termwire-no-such-program"));
        assert!(local().resolve("./sh").is_none());
        assert!(local().resolve("sh").is_some());
    }

    #[tokio::test]
    async fn streams_events_in_order() {
        let mut ev = local()
            .events(
                &argv(&["sh", "-c", "read x; echo \"got $x\"; echo oops >&2; exit 2"]),
                Some(b"line\n"),
            )
            .await
            .expect("starts");
        let (mut out, mut err, mut status) = (Vec::new(), Vec::new(), None);
        while let Some(e) = ev.next().await {
            match e {
                Event::Data(d) => out.extend(d),
                Event::ExtendedData { data, .. } => err.extend(data),
                Event::ExitStatus(c) => status = Some(c),
                Event::Closed => break,
                _ => {}
            }
        }
        assert_eq!(out, b"got line\n");
        assert_eq!(err, b"oops\n");
        assert_eq!(status, Some(2));
        assert!(ev.next().await.is_none());
    }

    #[tokio::test]
    async fn kill_stops_the_program() {
        let ev = local()
            .events(&argv(&["sleep", "30"]), None)
            .await
            .expect("starts");
        tokio::time::timeout(Duration::from_secs(5), ev.kill())
            .await
            .expect("stopped at once");
    }

    #[tokio::test]
    async fn streams_both_ways() {
        let mut s = local()
            .stream(&argv(&["sh", "-c", "cat; echo bye >&2"]))
            .await
            .expect("starts");
        s.write_all(b"hello").await.expect("write");
        s.shutdown().await.expect("closes stdin");
        let mut back = Vec::new();
        s.read_to_end(&mut back).await.expect("read");
        assert_eq!(back, b"hello");
        // stderr is read on its own; give it a moment after stdout ended.
        for _ in 0..50 {
            if s.stderr() == "bye\n" {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("stderr was {:?}", s.stderr());
    }
}
