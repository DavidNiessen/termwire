// SPDX-License-Identifier: GPL-3.0-or-later
//! Language servers for the editor: completion, diagnostics, go to definition and the rest
//! for files on this device (rust-analyzer, gopls, pyright…).
//!
//! * Termwire installs most known servers itself, on request, into its own folder
//!   ([`install`], from the pinned [`catalog`]); the others (those that need a toolchain such
//!   as Go) and the user's own come from the `PATH`. A managed install is used when there is
//!   one; otherwise the server is looked for on the `PATH` of the user's login shell and in the
//!   usual install folders ([`crate::shell_env`]), and started with that shell's environment.
//!   A server whose command the user set is always started with that command.
//! * Only servers of the known list (or the user's own entries in the device-only settings
//!   document `editor-lsp`) can be started, by id: the UI never passes a command line.
//! * A server starts only for a folder the user trusted (`trusted` in the same document, see
//!   [`crate::trust`]): language servers may run code from the project (build scripts, plugins).
//! * Messages are framed (`Content-Length`) here and passed to and from the UI as JSON text;
//!   servers stop when the UI stops them, when the vault locks, and with the app.

use crate::error::{CmdError, CmdResult, ErrorCode};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

pub mod catalog;
pub mod extract;
pub mod install;
pub mod java;

use install::{InstallError, Installer, LspInstallProgress, ManagedCommand, NODE_ID};

/// The settings document with the user's servers and trusted folders (device-only).
pub const LSP_DOC: &str = "editor-lsp";
/// Largest message accepted from a server.
const MAX_MESSAGE: usize = 64 * 1024 * 1024;
/// Most servers running at once.
const MAX_RUNNING: usize = 12;

/// A known language server.
struct Known {
    id: &'static str,
    name: &'static str,
    languages: &'static [&'static str],
    command: &'static str,
    args: &'static [&'static str],
    /// What it needs that Termwire does not install (servers that come with a toolchain).
    needs: Option<&'static str>,
    /// Other programs that serve the language, with their arguments, tried in order when
    /// `command` is not installed (an older server many still have).
    alternatives: &'static [(&'static str, &'static [&'static str])],
}

/// The known server `id`.
fn known(id: &str) -> Option<&'static Known> {
    KNOWN.iter().find(|k| k.id == id)
}

const KNOWN: &[Known] = &[
    Known {
        id: "rust-analyzer",
        name: "rust-analyzer",
        languages: &["rust"],
        command: "rust-analyzer",
        args: &[],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "typescript",
        name: "TypeScript",
        languages: &["typescript", "javascript"],
        command: "typescript-language-server",
        args: &["--stdio"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "pyright",
        name: "Pyright",
        languages: &["python"],
        command: "pyright-langserver",
        args: &["--stdio"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "pylsp",
        name: "python-lsp-server",
        languages: &["python"],
        command: "pylsp",
        args: &[],
        needs: Some("Python"),
        alternatives: &[],
    },
    Known {
        id: "gopls",
        name: "gopls",
        languages: &["go"],
        command: "gopls",
        args: &[],
        needs: Some("Go"),
        alternatives: &[],
    },
    Known {
        id: "clangd",
        name: "clangd",
        languages: &["c", "cpp", "objective-c"],
        command: "clangd",
        args: &[],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "bash",
        name: "Bash Language Server",
        languages: &["shell"],
        command: "bash-language-server",
        args: &["start"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "yaml",
        name: "YAML Language Server",
        languages: &["yaml"],
        command: "yaml-language-server",
        args: &["--stdio"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "lua",
        name: "Lua Language Server",
        languages: &["lua"],
        command: "lua-language-server",
        args: &[],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "marksman",
        name: "Marksman",
        languages: &["markdown"],
        command: "marksman",
        args: &["server"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "taplo",
        name: "Taplo",
        languages: &["toml"],
        command: "taplo",
        args: &["lsp", "stdio"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "jdtls",
        name: "Eclipse JDT",
        languages: &["java"],
        command: "jdtls",
        args: &[],
        needs: Some("Java"),
        alternatives: &[],
    },
    Known {
        id: "csharp",
        name: "csharp-ls",
        languages: &["csharp"],
        command: "csharp-ls",
        args: &[],
        needs: Some(".NET"),
        alternatives: &[],
    },
    Known {
        id: "php",
        name: "Intelephense",
        languages: &["php"],
        command: "intelephense",
        args: &["--stdio"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "ruby",
        name: "Ruby LSP",
        languages: &["ruby"],
        command: "ruby-lsp",
        args: &[],
        needs: Some("Ruby"),
        alternatives: &[],
    },
    Known {
        id: "kotlin",
        name: "Kotlin",
        languages: &["kotlin"],
        // JetBrains' server (Termwire installs it, with its own Java runtime). fwcd's older one,
        // deprecated in its favour, where only that is installed: it is built with the Kotlin
        // 2.1 compiler, which cannot read the standard library of Kotlin 2.3 and later (every
        // `listOf`, `map`, `it`… is then "unresolved"), so the UI offers JetBrains' server in
        // its place (`LspServerInfo::fallback`).
        command: "kotlin-lsp",
        args: &["--stdio"],
        needs: None,
        alternatives: &[("kotlin-language-server", &[])],
    },
    Known {
        id: "terraform",
        name: "terraform-ls",
        languages: &["hcl"],
        command: "terraform-ls",
        args: &["serve"],
        needs: None,
        alternatives: &[],
    },
    Known {
        id: "zls",
        name: "zls",
        languages: &["zig"],
        command: "zls",
        args: &[],
        needs: Some("Zig"),
        alternatives: &[],
    },
    Known {
        id: "dockerfile",
        name: "Dockerfile",
        languages: &["dockerfile"],
        command: "docker-langserver",
        args: &["--stdio"],
        needs: None,
        alternatives: &[],
    },
];

/// The user's settings for one server (overrides a known one with the same id, or adds one).
#[derive(Debug, Clone, Default, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LspServerPref {
    pub id: String,
    pub name: Option<String>,
    pub languages: Option<Vec<String>>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub enabled: Option<bool>,
}

/// The settings document `editor-lsp`.
#[derive(Debug, Clone, Default, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LspPrefs {
    pub servers: Vec<LspServerPref>,
    /// Folders whose servers may start (and their subfolders).
    pub trusted: Vec<String>,
}

/// A server as the editor sees it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LspServerInfo {
    pub id: String,
    pub name: String,
    pub languages: Vec<String>,
    pub command: String,
    pub args: Vec<String>,
    pub enabled: bool,
    /// The program that starts it ([`Self::source`] says where it is); `None` when it is not
    /// installed.
    pub path: Option<String>,
    /// Where the program comes from; `None` when it is not installed.
    pub source: Option<LspSource>,
    /// One of the built-in servers (removing the user's entry restores it).
    pub builtin: bool,
    /// What Termwire can install for it (`None`: Termwire does not install this server).
    pub managed: Option<LspManagedInfo>,
    /// What it needs that Termwire does not install (a toolchain such as Go), for servers that
    /// come with one.
    pub needs: Option<String>,
    /// It starts with one of the known server's alternatives (an older program found on the
    /// `PATH`, named in [`Self::command`]) because the known server is not installed.
    pub fallback: bool,
}

/// Where a server's program comes from, in the order they are tried: the user's own command
/// (always, when set), Termwire's managed install, then the `PATH`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LspSource {
    /// The command the user set in the server's settings.
    Custom,
    /// Installed by Termwire.
    Managed,
    /// Found on the `PATH`.
    Path,
}

/// A server Termwire can install, and what is installed of it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LspManagedInfo {
    /// The version Termwire installs (an update when it differs from [`Self::installed`]).
    pub version: String,
    /// The installed version, if any.
    pub installed: Option<String>,
    /// Whether there is a verified download for this system (no: unsupported platform).
    pub available: bool,
    /// Runs on the managed Node.js runtime (installed with the first such server).
    pub needs_node: bool,
    /// Bytes downloaded to install it (0 for Node-based servers: npm fetches them).
    pub download_size: f64,
    /// Bytes its folder uses.
    pub disk: f64,
    /// Being installed right now.
    pub installing: bool,
    pub license: String,
}

/// The managed Node.js runtime of the Node-based servers.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LspRuntimeStatus {
    /// The version Termwire installs.
    pub version: String,
    pub installed: Option<String>,
    pub available: bool,
    pub download_size: f64,
    pub disk: f64,
}

/// Termwire's language server folder.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LspManagedStatus {
    /// Whether Termwire can install servers on this system at all.
    pub supported: bool,
    pub node: LspRuntimeStatus,
    /// Bytes used by everything Termwire installed (servers, runtime, partial downloads).
    pub disk: f64,
    /// The folder they are installed in.
    pub folder: String,
}

/// What a running server sends the UI.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LspEvent {
    /// A JSON-RPC message.
    Message { data: String },
    /// The server's diagnostic output (stderr), line by line.
    Log { line: String },
    /// The server stopped.
    Exit { code: Option<i32> },
}

struct Running {
    /// The server's id.
    server: String,
    input: mpsc::Sender<String>,
    kill: Option<tokio::sync::oneshot::Sender<()>>,
    /// Changes (closes) once the server's processes are gone.
    ended: tokio::sync::watch::Receiver<()>,
}

impl Running {
    /// Asks it to stop; returns what says when it has.
    fn stop(mut self) -> tokio::sync::watch::Receiver<()> {
        if let Some(k) = self.kill.take() {
            let _ = k.send(());
        }
        self.ended
    }
}

/// The servers running and starting.
#[derive(Default)]
struct Servers {
    /// Running servers by session id.
    running: HashMap<String, Running>,
    /// Servers being started (their slot is taken): the server id, by start.
    starting: HashMap<u64, String>,
    next_start: u64,
}

/// Running servers by session id.
#[derive(Default)]
pub struct LspState {
    servers: Arc<Mutex<Servers>>,
    /// Server processes not yet reaped (also those already asked to stop).
    alive: Arc<std::sync::atomic::AtomicUsize>,
}

/// A server being started: it holds a place under [`MAX_RUNNING`], and is called off when its
/// server is stopped meanwhile (the vault locked, its files are being removed).
struct Starting {
    servers: Arc<Mutex<Servers>>,
    token: u64,
}

impl Starting {
    /// Takes a place for server `server`, if there is one.
    fn begin(servers: &Arc<Mutex<Servers>>, server: &str) -> CmdResult<Self> {
        let mut s = servers.lock();
        if s.running.len() + s.starting.len() >= MAX_RUNNING {
            return Err(CmdError::invalid("too many language servers are running"));
        }
        let token = s.next_start;
        s.next_start += 1;
        s.starting.insert(token, server.to_owned());
        Ok(Self {
            servers: Arc::clone(servers),
            token,
        })
    }

    /// Registers the started server as session `id`; `false` when it was called off.
    fn finish(self, id: &str, running: Running) -> bool {
        let mut s = self.servers.lock();
        if s.starting.remove(&self.token).is_none() {
            return false;
        }
        s.running.insert(id.to_owned(), running);
        true
    }
}

impl Drop for Starting {
    fn drop(&mut self) {
        self.servers.lock().starting.remove(&self.token);
    }
}

/// How long removing a server's files waits for its processes to end.
const STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Waits (at most `timeout`) until the servers of `ended` are gone.
async fn wait_ended(ended: Vec<tokio::sync::watch::Receiver<()>>, timeout: std::time::Duration) {
    let all = futures::future::join_all(ended.into_iter().map(|mut e| async move {
        // Closed once the server's task is done.
        while e.changed().await.is_ok() {}
    }));
    if tokio::time::timeout(timeout, all).await.is_err() {
        log::warn!("a language server did not stop in time");
    }
}

impl LspState {
    /// Stops the running sessions of servers `ids`, and calls off their starts (before their
    /// files are removed). Returns what says when they have ended.
    fn stop_servers(&self, ids: &[&str]) -> Vec<tokio::sync::watch::Receiver<()>> {
        let mut s = self.servers.lock();
        s.starting
            .retain(|_, server| !ids.contains(&server.as_str()));
        let stopped: Vec<String> = s
            .running
            .iter()
            .filter(|(_, r)| ids.contains(&r.server.as_str()))
            .map(|(id, _)| id.clone())
            .collect();
        stopped
            .iter()
            .filter_map(|id| s.running.remove(id))
            .map(Running::stop)
            .collect()
    }

    /// Stops every server and calls off the ones starting (vault lock, app exit).
    pub fn stop_all(&self) {
        let mut s = self.servers.lock();
        s.starting.clear();
        for (_, r) in s.running.drain() {
            drop(r.stop());
        }
    }

    /// Stops every server and waits up to `timeout` for them to end (app exit: the runtime
    /// goes away right after, and a child left behind would outlive the app).
    pub fn stop_all_and_wait(&self, timeout: std::time::Duration) {
        use std::sync::atomic::Ordering;
        self.stop_all();
        let deadline = std::time::Instant::now() + timeout;
        while self.alive.load(Ordering::Acquire) > 0 && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
}

/// Commands rustup puts into `~/.cargo/bin` as proxies. The proxy is there whether or not the
/// toolchain has the component, and without it exits at once ("Unknown binary
/// 'rust-analyzer.exe' in official toolchain…"), which would look like a broken server.
const RUSTUP_PROXIES: &[&str] = &["rust-analyzer"];

/// Finds the language server `command`: on the search path (see `find_command`), and for a rustup proxy
/// the program behind it (`None` when the toolchain lacks the component, so Termwire's own
/// install is offered instead).
fn find_server(command: &str) -> Option<PathBuf> {
    let program = find_command(command)?;
    if !RUSTUP_PROXIES.contains(&command) {
        return Some(program);
    }
    let dir = program.parent()?;
    let Some(rustup) = ["rustup", "rustup.exe"]
        .iter()
        .map(|n| dir.join(n))
        .find(|p| p.is_file())
    else {
        // A program of its own (a download, a package), not a proxy.
        return Some(program);
    };
    static CACHE: Mutex<Option<(PathBuf, std::time::Instant, Option<PathBuf>)>> = Mutex::new(None);
    if let Some((p, at, found)) = CACHE.lock().as_ref()
        && *p == program
        && at.elapsed() < std::time::Duration::from_secs(30)
    {
        return found.clone();
    }
    let found = match rustup_which(&rustup, command) {
        Which::Found(p) => Some(p),
        Which::Missing => None,
        Which::NoAnswer => Some(program.clone()),
    };
    *CACHE.lock() = Some((program, std::time::Instant::now(), found.clone()));
    found
}

/// What rustup says about a program of the default toolchain.
#[derive(Debug, PartialEq, Eq)]
enum Which {
    Found(PathBuf),
    /// The toolchain lacks the component.
    Missing,
    /// rustup did not answer (in time).
    NoAnswer,
}

/// Asks rustup where `command` of the default toolchain is.
fn rustup_which(rustup: &Path, command: &str) -> Which {
    rustup_answer(rustup, command).unwrap_or(Which::NoAnswer)
}

fn rustup_answer(rustup: &Path, command: &str) -> Option<Which> {
    let mut cmd = std::process::Command::new(rustup);
    cmd.args(["which", command])
        // Never installs a toolchain to answer.
        .env("RUSTUP_AUTO_INSTALL", "0")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().ok()?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let status = loop {
        if let Some(status) = child.try_wait().ok()? {
            break status;
        }
        if std::time::Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    };
    if !status.success() {
        return Some(Which::Missing);
    }
    let mut out = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
    let path = PathBuf::from(out.trim());
    Some(if path.is_file() {
        Which::Found(path)
    } else {
        Which::Missing
    })
}

/// Finds `command` where the user's shell would (see [`crate::shell_env::search_path`]), with
/// `PATHEXT` on Windows; absolute paths are taken as they are.
fn find_command(command: &str) -> Option<PathBuf> {
    find_in(command, &crate::shell_env::search_path())
}

/// Finds `command` in folders `dirs`, by name only.
fn find_in(command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let p = Path::new(command);
    if p.is_absolute() {
        return p.is_file().then(|| p.to_path_buf());
    }
    if command.is_empty() || command.contains(['/', '\\']) {
        return None;
    }
    let exts = if cfg!(windows) {
        let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
        command_suffixes(command, &pathext)
    } else {
        vec![String::new()]
    };
    for dir in dirs {
        for ext in &exts {
            let candidate = dir.join(format!("{command}{ext}"));
            if candidate.is_file() {
                return Some(if cfg!(windows) {
                    named_as_on_disk(candidate)
                } else {
                    candidate
                });
            }
        }
    }
    None
}

/// What Windows tries after `command` (as `CreateProcess` and `where` do): the name as it is
/// when it ends in one of `pathext`'s extensions (`kotlin-lsp.cmd`), else each extension.
fn command_suffixes(command: &str, pathext: &str) -> Vec<String> {
    let exts: Vec<&str> = pathext.split(';').filter(|e| !e.is_empty()).collect();
    let lower = command.to_ascii_lowercase();
    if exts
        .iter()
        .any(|e| lower.ends_with(&e.to_ascii_lowercase()))
    {
        vec![String::new()]
    } else {
        exts.into_iter().map(str::to_owned).collect()
    }
}

/// `path` with its file name spelled as in its folder (Windows matches names in any case:
/// `PATHEXT`'s `.EXE` finds `server.exe`).
fn named_as_on_disk(path: PathBuf) -> PathBuf {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return path;
    };
    let name = name.to_string_lossy();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return path;
    };
    let mut other = None;
    for entry in entries.flatten() {
        let real = entry.file_name();
        let real_name = real.to_string_lossy();
        if real_name == name {
            return path;
        }
        if other.is_none() && real_name.eq_ignore_ascii_case(&name) {
            other = Some(real);
        }
    }
    other.map_or(path.clone(), |real| dir.join(real))
}

/// The known servers with the user's settings applied.
fn effective(prefs: &LspPrefs) -> Vec<LspServerInfo> {
    let mut out: Vec<LspServerInfo> = KNOWN
        .iter()
        .map(|k| LspServerInfo {
            id: k.id.to_owned(),
            name: k.name.to_owned(),
            languages: k.languages.iter().map(|s| (*s).to_owned()).collect(),
            command: k.command.to_owned(),
            args: k.args.iter().map(|s| (*s).to_owned()).collect(),
            enabled: true,
            path: None,
            source: None,
            builtin: true,
            managed: None,
            needs: k.needs.map(str::to_owned),
            fallback: false,
        })
        .collect();
    for p in &prefs.servers {
        if p.id.is_empty() || p.id.len() > 64 {
            continue;
        }
        let i = out.iter().position(|s| s.id == p.id).unwrap_or_else(|| {
            out.push(LspServerInfo {
                id: p.id.clone(),
                name: p.id.clone(),
                languages: Vec::new(),
                command: String::new(),
                args: Vec::new(),
                enabled: true,
                path: None,
                source: None,
                builtin: false,
                managed: None,
                needs: None,
                fallback: false,
            });
            out.len() - 1
        });
        let s = &mut out[i];
        if let Some(v) = &p.name {
            s.name.clone_from(v);
        }
        if let Some(v) = &p.languages {
            s.languages.clone_from(v);
        }
        if let Some(v) = &p.command {
            s.command.clone_from(v);
        }
        if let Some(v) = &p.args {
            s.args.clone_from(v);
        }
        if let Some(v) = p.enabled {
            s.enabled = v;
        }
    }
    out.retain(|s| !s.command.is_empty());
    out
}

fn prefs(app: &AppHandle) -> LspPrefs {
    crate::prefs::load(app, LSP_DOC)
}

/// Whether `root` is a trusted folder or inside one (see [`crate::trust`]).
fn trusted(prefs: &LspPrefs, root: &Path) -> bool {
    crate::trust::covers(&prefs.trusted, root)
}

/// Managed language servers (`None` where Termwire cannot keep a folder for them).
pub struct LspInstalls(Option<Arc<Installer>>);

impl LspInstalls {
    pub fn new(app_data: &Path) -> Self {
        Self(
            Installer::new(app_data)
                .inspect_err(|e| tracing::warn!(error = %e, "managed language servers are off"))
                .ok()
                .map(Arc::new),
        )
    }

    fn get(&self) -> CmdResult<Arc<Installer>> {
        self.0.clone().ok_or_else(|| {
            CmdError::new(
                ErrorCode::Unsupported,
                "Termwire cannot install language servers here.",
            )
        })
    }
}

/// How a server starts.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Resolved {
    program: PathBuf,
    args: Vec<String>,
    source: LspSource,
}

/// Whether `server` runs a command the user set (rather than the known server's).
fn custom_command(server: &LspServerInfo) -> bool {
    known(&server.id).is_none_or(|k| k.command != server.command)
}

/// How `server` starts: the user's own command when they set one; otherwise the managed
/// install (`managed`) when there is one; otherwise the known command from the `PATH`, then
/// the known server's alternatives.
fn resolve(
    server: &LspServerInfo,
    managed: Option<ManagedCommand>,
    find: impl Fn(&str) -> Option<PathBuf>,
) -> Option<Resolved> {
    let from_path = |source| {
        find(&server.command).map(|program| Resolved {
            program,
            args: server.args.clone(),
            source,
        })
    };
    if custom_command(server) {
        return from_path(LspSource::Custom);
    }
    if let Some(m) = managed {
        return Some(Resolved {
            program: m.program,
            args: m.args,
            source: LspSource::Managed,
        });
    }
    from_path(LspSource::Path).or_else(|| {
        let alternatives = known(&server.id).map_or(&[][..], |k| k.alternatives);
        alternatives.iter().find_map(|(command, args)| {
            find(command).map(|program| Resolved {
                program,
                args: args.iter().map(|a| (*a).to_owned()).collect(),
                source: LspSource::Path,
            })
        })
    })
}

/// The alternative of known server `server` that `program` is, if it is one.
fn alternative_name(server: &LspServerInfo, program: &Path) -> Option<&'static str> {
    let stem = program.file_stem()?.to_str()?;
    known(&server.id)?
        .alternatives
        .iter()
        .map(|(command, _)| *command)
        .find(|c| *c == stem && *c != server.command)
}

/// `server` with where its program is (`managed`: Termwire's install, if any; `find` looks on
/// the `PATH`): its path and source, and, when one of its alternatives runs, which one and how.
fn locate(
    mut server: LspServerInfo,
    managed: Option<ManagedCommand>,
    find: impl Fn(&str) -> Option<PathBuf>,
) -> LspServerInfo {
    let resolved = resolve(&server, managed, find);
    server.path = resolved
        .as_ref()
        .map(|r| r.program.to_string_lossy().into_owned());
    if let Some(r) = resolved.as_ref().filter(|r| r.source == LspSource::Path)
        && let Some(name) = alternative_name(&server, &r.program)
    {
        server.command = name.to_owned();
        server.args.clone_from(&r.args);
        server.fallback = true;
    }
    server.source = resolved.map(|r| r.source);
    server
}

/// The managed command of `id`, if it is installed.
fn managed_command(installer: Option<&Installer>, id: &str) -> Option<ManagedCommand> {
    installer
        .zip(catalog::managed(id))
        .and_then(|(i, m)| i.command(m))
}

/// What Termwire can install of server `id`.
fn managed_info(installer: Option<&Installer>, id: &str) -> Option<LspManagedInfo> {
    let installer = installer?;
    let m = catalog::managed(id)?;
    let state = installer.state(m.id, m.version);
    let available = installer
        .platform()
        .is_some_and(|p| m.supports(p) && m.is_verified(p));
    Some(LspManagedInfo {
        version: m.version.to_owned(),
        installed: state.version,
        available,
        needs_node: m.needs_node(),
        download_size: installer.platform().map_or(0, |p| m.download_size(p)) as f64,
        disk: state.disk as f64,
        installing: installer.installing(m.id),
        license: m.license.to_owned(),
    })
}

/// The language servers the editor can use, and whether (and from where) each is installed.
#[tauri::command]
#[specta::specta]
pub async fn lsp_servers(
    app: AppHandle,
    installs: State<'_, LspInstalls>,
) -> CmdResult<Vec<LspServerInfo>> {
    let list = effective(&prefs(&app));
    let installer = installs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let installer = installer.as_deref();
        list.into_iter()
            .map(|mut s| {
                if s.builtin {
                    s.managed = managed_info(installer, &s.id);
                }
                let managed = managed_command(installer, &s.id);
                locate(s, managed, find_server)
            })
            .collect()
    })
    .await
    .map_err(|e| CmdError::internal(e.to_string()))
}

/// Termwire's language server folder: the Node.js runtime and the space used.
#[tauri::command]
#[specta::specta]
pub async fn lsp_managed_status(installs: State<'_, LspInstalls>) -> CmdResult<LspManagedStatus> {
    let installer = installs.get()?;
    tauri::async_runtime::spawn_blocking(move || {
        let node = installer.node_runtime();
        let state = installer.state(NODE_ID, node.version);
        let platform = installer.platform();
        let asset = platform.and_then(|p| node.asset(p));
        LspManagedStatus {
            supported: platform.is_some() && !cfg!(mobile),
            node: LspRuntimeStatus {
                version: node.version.to_owned(),
                installed: state.version,
                available: asset.is_some_and(catalog::Asset::is_verified),
                download_size: asset.map_or(0, |a| a.size) as f64,
                disk: state.disk as f64,
            },
            disk: install::disk_usage(installer.root()) as f64,
            folder: installer.root().to_string_lossy().into_owned(),
        }
    })
    .await
    .map_err(|e| CmdError::internal(e.to_string()))
}

fn install_error(e: InstallError) -> CmdError {
    match e {
        InstallError::Cancelled => CmdError::new(ErrorCode::Cancelled, "cancelled"),
        InstallError::Unsupported(m) => CmdError::new(ErrorCode::Unsupported, m),
        InstallError::Busy => CmdError::new(ErrorCode::Conflict, e.to_string()),
        InstallError::Failed(m) => CmdError::internal(m),
    }
}

/// Installs (or updates) known server `server_id` into Termwire's folder, with the Node.js
/// runtime if it needs it and that is not installed yet. Progress arrives on `channel`; returns
/// the installed version once the server can start.
#[tauri::command]
#[specta::specta]
pub async fn lsp_install(
    installs: State<'_, LspInstalls>,
    server_id: String,
    channel: Channel<LspInstallProgress>,
) -> CmdResult<String> {
    if cfg!(mobile) {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "Language servers run on desktops only.",
        ));
    }
    let installer = installs.get()?;
    let m = catalog::managed(&server_id)
        .ok_or_else(|| CmdError::not_found(format!("Termwire does not install {server_id}")))?;
    let result = installer
        .install(m, move |p| {
            let _ = channel.send(p);
        })
        .await;
    result.map_err(install_error)
}

/// Cancels the install of `server_id` (the partial download is kept and resumed next time).
#[tauri::command]
#[specta::specta]
pub fn lsp_install_cancel(installs: State<'_, LspInstalls>, server_id: String) {
    if let Some(i) = &installs.0 {
        i.cancel(&server_id);
    }
}

/// Removes Termwire's install of `server_id` (or, with `node`, the Node.js runtime), stopping
/// its running sessions first.
#[tauri::command]
#[specta::specta]
pub async fn lsp_uninstall(
    lsp: State<'_, LspState>,
    installs: State<'_, LspInstalls>,
    server_id: String,
) -> CmdResult<()> {
    let installer = installs.get()?;
    // What uses the files: the servers, and installs (of the runtime: those that need it).
    let users: Vec<&str> = if server_id == NODE_ID {
        catalog::MANAGED
            .iter()
            .filter(|m| m.needs_node())
            .map(|m| m.id)
            .collect()
    } else if let Some(m) = catalog::managed(&server_id) {
        vec![m.id]
    } else {
        return Err(CmdError::not_found(format!(
            "Termwire does not install {server_id}"
        )));
    };
    let ended = lsp.stop_servers(&users);
    let mut held = users.clone();
    held.push(server_id.as_str());
    // A running install ends first (and no new one starts until the files are gone); the
    // servers' files can be removed once they no longer run (Windows keeps them open).
    let hold = installer.hold(&held).await;
    wait_ended(ended, STOP_WAIT).await;
    let remove = Arc::clone(&installer);
    let result = tauri::async_runtime::spawn_blocking(move || remove.uninstall(&server_id))
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
        .map_err(install_error);
    drop(hold);
    result
}

/// Removes every server Termwire installed, the Node.js runtime and partial downloads.
#[tauri::command]
#[specta::specta]
pub async fn lsp_uninstall_all(
    lsp: State<'_, LspState>,
    installs: State<'_, LspInstalls>,
) -> CmdResult<()> {
    let installer = installs.get()?;
    let mut ids: Vec<&str> = catalog::MANAGED.iter().map(|m| m.id).collect();
    let ended = lsp.stop_servers(&ids);
    ids.push(NODE_ID);
    let hold = installer.hold(&ids).await;
    wait_ended(ended, STOP_WAIT).await;
    let remove = Arc::clone(&installer);
    let result = tauri::async_runtime::spawn_blocking(move || remove.uninstall_all())
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
        .map_err(install_error);
    drop(hold);
    result
}

/// Reads `Content-Length`-framed messages from `out` and passes them on.
async fn read_messages<R: tokio::io::AsyncRead + Unpin>(out: R, channel: &Channel<LspEvent>) {
    let mut reader = BufReader::new(out);
    loop {
        let mut length: Option<usize> = None;
        loop {
            let mut header = String::new();
            match reader.read_line(&mut header).await {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let header = header.trim_end();
            if header.is_empty() {
                break;
            }
            if let Some((k, v)) = header.split_once(':')
                && k.trim().eq_ignore_ascii_case("content-length")
            {
                length = v.trim().parse().ok();
            }
        }
        let Some(n) = length.filter(|n| *n <= MAX_MESSAGE) else {
            return;
        };
        let mut body = vec![0u8; n];
        if reader.read_exact(&mut body).await.is_err() {
            return;
        }
        let data = String::from_utf8_lossy(&body).into_owned();
        if channel.send(LspEvent::Message { data }).is_err() {
            return;
        }
    }
}

/// Frames one message for a server's stdin.
fn frame(message: &str) -> Vec<u8> {
    let mut out = format!("Content-Length: {}\r\n\r\n", message.len()).into_bytes();
    out.extend_from_slice(message.as_bytes());
    out
}

/// Starts server `server_id` for folder `root`; its messages and its end arrive on `channel`.
/// Returns the session id for [`lsp_send`] and [`lsp_stop`].
#[tauri::command]
#[specta::specta]
pub async fn lsp_start(
    app: AppHandle,
    lsp: State<'_, LspState>,
    installs: State<'_, LspInstalls>,
    server_id: String,
    root: String,
    channel: Channel<LspEvent>,
) -> CmdResult<String> {
    if cfg!(mobile) {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "Language servers run on desktops only.",
        ));
    }
    let prefs = prefs(&app);
    let server = effective(&prefs)
        .into_iter()
        .find(|s| s.id == server_id && s.enabled)
        .ok_or_else(|| CmdError::not_found(format!("no language server {server_id}")))?;
    let root =
        // Without Windows' `\\?\` prefix: servers get the folder as the user knows it.
        dunce::canonicalize(&root).map_err(|e| CmdError::invalid(format!("{root}: {e}")))?;
    if !root.is_dir() {
        return Err(CmdError::invalid(
            "the folder of a language server must be a folder",
        ));
    }
    if !trusted(&prefs, &root) {
        return Err(CmdError::new(
            ErrorCode::Authentication,
            "This folder is not trusted for language servers.",
        ));
    }
    // Its place is taken now: starts at the same time count, and a stop meanwhile calls it off.
    let starting = Starting::begin(&lsp.servers, &server.id)?;
    let managed = managed_command(installs.0.as_deref(), &server.id);
    // Looking for it may ask the login shell for its environment (blocking, at most seconds).
    let lookup = server.clone();
    let (resolved, env) = tauri::async_runtime::spawn_blocking(move || {
        (
            resolve(&lookup, managed, find_server),
            crate::shell_env::vars(),
        )
    })
    .await
    .map_err(|e| CmdError::internal(e.to_string()))?;
    let Resolved {
        program,
        args,
        source,
    } = resolved.ok_or_else(|| {
        CmdError::not_found(format!(
            "{} is not installed (not found on PATH)",
            server.command
        ))
    })?;
    // A server on the user's Java gets one it can run on (see `java`).
    let (env, java_note) =
        if java::SERVERS.contains(&server.id.as_str()) && source != LspSource::Managed {
            let (program, name) = (program.clone(), server.name.clone());
            tauri::async_runtime::spawn_blocking(move || java_env(&program, &name, env))
                .await
                .map_err(|e| CmdError::internal(e.to_string()))??
        } else {
            (env, None)
        };
    // npm installs language servers as .cmd shims on Windows: started as they are, the
    // standard library runs them with cmd.exe and quotes their arguments for it.
    let mut cmd = tokio::process::Command::new(&program);
    // The environment of the user's shell (its PATH, JAVA_HOME…), as in a terminal: servers
    // start their runtime (java, node, go) from it.
    cmd.envs(env)
        .args(&args)
        .current_dir(&root)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // No console window flashing up.
        cmd.creation_flags(0x0800_0000);
    }
    // A process group of its own, killed together (a wrapper script and the server it starts).
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .spawn()
        .map_err(|e| CmdError::internal(format!("{}: {e}", server.command)))?;
    let (Some(mut stdin), Some(stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err(CmdError::internal(
            "the language server has no standard streams",
        ));
    };
    let id = uuid::Uuid::now_v7().to_string();
    let (input, mut rx) = mpsc::channel::<String>(256);
    let (kill, killed) = tokio::sync::oneshot::channel::<()>();
    let (gone, ended) = tokio::sync::watch::channel(());
    let pid = child.id();
    let running = Running {
        server: server.id.clone(),
        input,
        kill: Some(kill),
        ended,
    };
    if !starting.finish(&id, running) {
        // Stopped while it started (the vault locked, its files are being removed).
        end_tree(pid).await;
        let _ = child.kill().await;
        return Err(CmdError::new(
            ErrorCode::Cancelled,
            "the language server was stopped while it started",
        ));
    }

    tauri::async_runtime::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if stdin.write_all(&frame(&msg)).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });
    if let Some(line) = java_note {
        let _ = channel.send(LspEvent::Log { line });
    }
    let log = channel.clone();
    let errors = tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let line: String = line.chars().take(2000).collect();
            if log.send(LspEvent::Log { line }).is_err() {
                break;
            }
        }
    });
    let servers = lsp.servers.clone();
    let alive = lsp.alive.clone();
    alive.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    let session = id.clone();
    tauri::async_runtime::spawn(async move {
        let events = channel.clone();
        let read = read_messages(stdout, &events);
        tokio::select! {
            () = read => {}
            _ = killed => {}
        }
        // With what it started: a wrapper (an npm shim's cmd.exe, a script) ending leaves the
        // real server running otherwise.
        end_tree(pid).await;
        let _ = child.start_kill();
        let code = child.wait().await.ok().and_then(|s| s.code());
        // What the server said last goes out before its exit, so a server that stops at once
        // can say why ("Unknown binary…").
        let _ = tokio::time::timeout(std::time::Duration::from_millis(500), errors).await;
        alive.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
        servers.lock().running.remove(&session);
        drop(gone);
        let _ = channel.send(LspEvent::Exit { code });
    });
    Ok(id)
}

/// Kills server process `pid` and every process it started (before it is reaped, while its
/// children can still be told by their parent).
async fn end_tree(pid: Option<u32>) {
    #[cfg(desktop)]
    if let Some(pid) = pid {
        let _ = tauri::async_runtime::spawn_blocking(move || proc_tree::kill_tree(pid)).await;
    }
    #[cfg(not(desktop))]
    let _ = pid;
}

/// Variables of a server's environment, over Termwire's own.
type Env = Vec<(String, String)>;

/// The environment of a server that runs on the user's Java (`program`, named `name`): `env`
/// as it is when the Java it would use is new enough, else with a JDK that is, and a line for
/// the server's log saying which. An error when none is installed.
fn java_env(program: &Path, name: &str, mut env: Env) -> CmdResult<(Env, Option<String>)> {
    let needs = java::required(program);
    // The server also inherits Termwire's own environment, under the shell's.
    let current = java::current(|k| {
        env.iter()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.clone())
            .or_else(|| std::env::var(k).ok())
    });
    match java::plan(needs, &current, &java::installed()) {
        Ok(java::Plan::Keep) => Ok((env, None)),
        Ok(java::Plan::Use(jdk)) => {
            java::with_jdk(&mut env, &jdk);
            let note = format!(
                "Termwire: {name} needs Java {needs} or newer; starting it with Java {} from {}",
                jdk.version,
                jdk.home.display()
            );
            Ok((env, Some(note)))
        }
        Err(too_old) => Err(CmdError::new(ErrorCode::NotFound, too_old.message(name))),
    }
}

/// Sends a JSON-RPC message to server session `session`.
#[tauri::command]
#[specta::specta]
pub async fn lsp_send(lsp: State<'_, LspState>, session: String, message: String) -> CmdResult<()> {
    let input = lsp
        .servers
        .lock()
        .running
        .get(&session)
        .map(|r| r.input.clone())
        .ok_or_else(|| CmdError::not_found("the language server is not running"))?;
    input
        .send(message)
        .await
        .map_err(|_| CmdError::not_found("the language server is not running"))
}

/// Stops server session `session`.
#[tauri::command]
#[specta::specta]
pub fn lsp_stop(lsp: State<'_, LspState>, session: String) {
    let stopped = lsp.servers.lock().running.remove(&session);
    if let Some(r) = stopped {
        drop(r.stop());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A running server for the bookkeeping tests (no process).
    fn running(server: &str) -> (Running, tokio::sync::watch::Sender<()>) {
        let (input, _) = mpsc::channel(1);
        let (gone, ended) = tokio::sync::watch::channel(());
        let r = Running {
            server: server.to_owned(),
            input,
            kill: None,
            ended,
        };
        (r, gone)
    }

    #[test]
    fn starts_take_their_place_and_are_called_off_by_stops() {
        let lsp = LspState::default();
        let mut starts: Vec<Starting> = (0..MAX_RUNNING)
            .map(|_| Starting::begin(&lsp.servers, "gopls").expect("room"))
            .collect();
        // Starts at the same time count before they run.
        assert!(Starting::begin(&lsp.servers, "gopls").is_err());
        // A failed start gives its place back.
        starts.pop();
        let start = Starting::begin(&lsp.servers, "pyright").expect("room again");
        assert!(start.finish("a", running("pyright").0));
        assert!(lsp.servers.lock().running.contains_key("a"));
        // The vault locks while the others start: they are called off.
        lsp.stop_all();
        let start = starts.pop().expect("start");
        assert!(!start.finish("b", running("gopls").0));
        assert!(lsp.servers.lock().running.is_empty());
        drop(starts);
        assert!(lsp.servers.lock().starting.is_empty());
    }

    #[tokio::test]
    async fn removing_files_waits_for_their_servers_to_end() {
        let lsp = LspState::default();
        let (a, gone) = running("pyright");
        let (b, _other) = running("gopls");
        lsp.servers.lock().running.insert("a".into(), a);
        lsp.servers.lock().running.insert("b".into(), b);
        let starting = Starting::begin(&lsp.servers, "pyright").expect("room");
        let ended = lsp.stop_servers(&["pyright"]);
        assert_eq!(ended.len(), 1);
        assert!(!starting.finish("c", running("pyright").0));
        assert!(lsp.servers.lock().running.contains_key("b"));
        let wait = tokio::spawn(wait_ended(ended, std::time::Duration::from_secs(30)));
        tokio::task::yield_now().await;
        assert!(!wait.is_finished());
        drop(gone);
        tokio::time::timeout(std::time::Duration::from_secs(5), wait)
            .await
            .expect("in time")
            .expect("joins");
    }

    #[test]
    fn user_entries_override_and_add() {
        let prefs = LspPrefs {
            servers: vec![
                LspServerPref {
                    id: "gopls".into(),
                    enabled: Some(false),
                    ..LspServerPref::default()
                },
                LspServerPref {
                    id: "mine".into(),
                    languages: Some(vec!["elixir".into()]),
                    command: Some("elixir-ls".into()),
                    ..LspServerPref::default()
                },
                LspServerPref {
                    id: "incomplete".into(),
                    ..LspServerPref::default()
                },
            ],
            trusted: Vec::new(),
        };
        let list = effective(&prefs);
        assert!(
            !list
                .iter()
                .find(|s| s.id == "gopls")
                .expect("gopls")
                .enabled
        );
        let mine = list.iter().find(|s| s.id == "mine").expect("mine");
        assert_eq!(mine.languages, vec!["elixir"]);
        assert!(!mine.builtin);
        assert!(
            list.iter().all(|s| s.id != "incomplete"),
            "no command: left out"
        );
    }

    #[test]
    fn trust_covers_subfolders_only() {
        let base = std::env::temp_dir();
        let prefs = LspPrefs {
            servers: Vec::new(),
            trusted: vec![
                base.join("proj").to_string_lossy().into_owned(),
                "relative".into(),
            ],
        };
        assert!(trusted(&prefs, &base.join("proj")));
        assert!(trusted(&prefs, &base.join("proj").join("sub")));
        assert!(!trusted(&prefs, &base.join("projects")));
        assert!(!trusted(&prefs, &base));
        assert!(!trusted(&prefs, Path::new("relative")));
    }

    #[test]
    fn trust_compares_canonical_paths() -> std::io::Result<()> {
        // The server's folder arrives canonical (symlinks resolved; on Windows `\\?\C:\…` from
        // std, which the trusted list never has): a trusted folder reached another way matches.
        let dir = tempfile::tempdir()?;
        let real = dir.path().join("real");
        std::fs::create_dir_all(real.join("sub"))?;
        let root = dunce::canonicalize(real.join("sub"))?;
        let prefs = LspPrefs {
            servers: Vec::new(),
            trusted: vec![real.to_string_lossy().into_owned()],
        };
        assert!(trusted(&prefs, &root));
        #[cfg(unix)]
        {
            let link = dir.path().join("link");
            std::os::unix::fs::symlink(&real, &link)?;
            let via_link = LspPrefs {
                servers: Vec::new(),
                trusted: vec![link.to_string_lossy().into_owned()],
            };
            assert!(trusted(&via_link, &root));
        }
        #[cfg(windows)]
        {
            let upper = LspPrefs {
                servers: Vec::new(),
                trusted: vec![real.to_string_lossy().to_uppercase()],
            };
            assert!(trusted(&upper, &std::fs::canonicalize(real.join("sub"))?));
        }
        Ok(())
    }

    #[tokio::test]
    async fn frames_and_reads_messages() {
        assert_eq!(frame("{}"), b"Content-Length: 2\r\n\r\n{}");
        let (mut tx, rx) = tokio::io::duplex(1024);
        tx.write_all(
            b"Content-Length: 7\r\nContent-Type: x\r\n\r\n{\"a\":1}Content-Length: 2\r\n\r\n[]",
        )
        .await
        .expect("write");
        drop(tx);
        let got = Arc::new(Mutex::new(Vec::new()));
        let sink = got.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(j) = body {
                sink.lock().push(j);
            }
            Ok(())
        });
        read_messages(rx, &channel).await;
        let got = got.lock();
        assert_eq!(got.len(), 2);
        assert!(got[0].contains("{\\\"a\\\":1}"));
    }

    #[test]
    fn resolution_prefers_the_users_command_then_managed_then_path() {
        let list = effective(&LspPrefs::default());
        let ts = list
            .iter()
            .find(|s| s.id == "typescript")
            .expect("typescript");
        let managed = ManagedCommand {
            program: PathBuf::from("/lsp/node/24/bin/node"),
            args: vec!["/lsp/typescript/6/cli.mjs".into(), "--stdio".into()],
            version: "6".into(),
        };
        let on_path = |c: &str| {
            Some(if c.starts_with('/') {
                PathBuf::from(c)
            } else {
                PathBuf::from(format!("/usr/bin/{c}"))
            })
        };
        let nowhere = |_: &str| None;

        // Managed first, even when the server is also on the PATH.
        let r = resolve(ts, Some(managed.clone()), on_path).expect("managed");
        assert_eq!(r.source, LspSource::Managed);
        assert_eq!(r.program, managed.program);
        assert_eq!(r.args, managed.args);
        // Then the PATH, with the known arguments.
        let r = resolve(ts, None, on_path).expect("path");
        assert_eq!(r.source, LspSource::Path);
        assert_eq!(
            r.program,
            PathBuf::from("/usr/bin/typescript-language-server")
        );
        assert_eq!(r.args, vec!["--stdio"]);
        assert!(resolve(ts, None, nowhere).is_none());

        // A command the user set always wins, and is never replaced by the managed one.
        let prefs = LspPrefs {
            servers: vec![LspServerPref {
                id: "typescript".into(),
                command: Some("/opt/my-ts-ls".into()),
                args: Some(vec!["--stdio".into(), "--log-level=4".into()]),
                ..LspServerPref::default()
            }],
            trusted: Vec::new(),
        };
        let list = effective(&prefs);
        let mine = list
            .iter()
            .find(|s| s.id == "typescript")
            .expect("typescript");
        let r = resolve(mine, Some(managed.clone()), on_path).expect("custom");
        assert_eq!(r.source, LspSource::Custom);
        assert_eq!(r.program, PathBuf::from("/opt/my-ts-ls"));
        assert_eq!(r.args, vec!["--stdio", "--log-level=4"]);
        assert!(resolve(mine, Some(managed), nowhere).is_none());
    }

    #[test]
    fn toolchain_servers_say_what_they_need() {
        let list = effective(&LspPrefs::default());
        let need = |id: &str| {
            list.iter()
                .find(|s| s.id == id)
                .and_then(|s| s.needs.clone())
        };
        assert_eq!(need("gopls").as_deref(), Some("Go"));
        assert_eq!(need("ruby").as_deref(), Some("Ruby"));
        assert_eq!(need("jdtls").as_deref(), Some("Java"));
        assert_eq!(need("typescript"), None);
        // Every known server is either managed or needs a toolchain (none is left to the PATH
        // without a hint), and no server needing a toolchain is managed.
        for k in KNOWN {
            assert!(
                catalog::managed(k.id).is_some() != k.needs.is_some(),
                "{}",
                k.id
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn rustup_says_where_the_real_program_is() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tmp");
        let real = dir.path().join("toolchain-rust-analyzer");
        std::fs::write(&real, b"").expect("write");
        let script = |name: &str, body: &str| {
            let p = dir.path().join(name);
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).expect("write");
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).expect("mode");
            p
        };
        let with = script("rustup-with", &format!("echo {}", real.display()));
        assert_eq!(rustup_which(&with, "rust-analyzer"), Which::Found(real));
        // The toolchain lacks the component: the proxy would only say "Unknown binary".
        let without = script(
            "rustup-without",
            "echo \"error: 'rust-analyzer' is not installed\" >&2; exit 1",
        );
        assert_eq!(rustup_which(&without, "rust-analyzer"), Which::Missing);
        // No answer: the proxy is used as it is.
        assert_eq!(
            rustup_which(&dir.path().join("missing"), "rust-analyzer"),
            Which::NoAnswer
        );
    }

    #[test]
    fn tries_the_extensions_windows_would() {
        let pathext = ".COM;.EXE;.BAT;.CMD;";
        assert_eq!(
            command_suffixes("kotlin-lsp", pathext),
            [".COM", ".EXE", ".BAT", ".CMD"]
        );
        assert_eq!(command_suffixes("kotlin-lsp.cmd", pathext), [""]);
        assert_eq!(command_suffixes("Server.Exe", pathext), [""]);
        // A dot that is not an extension Windows runs.
        assert_eq!(command_suffixes("node.js", pathext).len(), 4);
    }

    #[test]
    fn names_a_file_as_it_is_on_disk() {
        let dir = tempfile::tempdir().expect("tmp");
        std::fs::write(dir.path().join("Server.exe"), b"").expect("write");
        assert_eq!(
            named_as_on_disk(dir.path().join("server.EXE")),
            dir.path().join("Server.exe")
        );
        assert_eq!(
            named_as_on_disk(dir.path().join("Server.exe")),
            dir.path().join("Server.exe")
        );
    }

    #[test]
    fn finds_commands_on_path_only_by_name() {
        let dir = tempfile::tempdir().expect("tmp");
        let exe = if cfg!(windows) {
            "server.exe"
        } else {
            "server"
        };
        std::fs::write(dir.path().join(exe), b"").expect("write");
        let dirs = [PathBuf::from("/nowhere"), dir.path().to_path_buf()];
        // As spelled on disk, whatever case `PATHEXT` has.
        assert_eq!(find_in("server", &dirs), Some(dir.path().join(exe)));
        // With its extension, as Windows finds it too.
        if cfg!(windows) {
            assert_eq!(find_in("server.exe", &dirs), Some(dir.path().join(exe)));
            assert_eq!(find_in("SERVER.EXE", &dirs), Some(dir.path().join(exe)));
        }
        assert!(find_in("definitely-not-a-command-termwire", &dirs).is_none());
        assert!(find_in("../evil", &dirs).is_none());
        assert!(find_in("", &dirs).is_none());
    }

    #[test]
    fn falls_back_to_a_known_servers_alternatives() {
        let list = effective(&LspPrefs::default());
        let kotlin = list.iter().find(|s| s.id == "kotlin").expect("kotlin");
        assert_eq!(kotlin.command, "kotlin-lsp");
        let only = |name: &'static str| {
            move |c: &str| (c == name).then(|| PathBuf::from(format!("/opt/homebrew/bin/{c}")))
        };
        // JetBrains' server first, over stdio.
        let both = |c: &str| Some(PathBuf::from(format!("/opt/homebrew/bin/{c}")));
        let r = resolve(kotlin, None, both).expect("kotlin-lsp");
        assert_eq!(r.program, PathBuf::from("/opt/homebrew/bin/kotlin-lsp"));
        assert_eq!(r.args, vec!["--stdio"]);
        // The older server where it is the one installed, with its own arguments.
        let r = resolve(kotlin, None, only("kotlin-language-server")).expect("fwcd");
        assert_eq!(
            r.program,
            PathBuf::from("/opt/homebrew/bin/kotlin-language-server")
        );
        assert!(r.args.is_empty());
        assert_eq!(r.source, LspSource::Path);
        assert_eq!(
            alternative_name(kotlin, &r.program),
            Some("kotlin-language-server")
        );
        assert_eq!(alternative_name(kotlin, Path::new("/bin/kotlin-lsp")), None);
        // A command the user set is never replaced by an alternative.
        let prefs = LspPrefs {
            servers: vec![LspServerPref {
                id: "kotlin".into(),
                command: Some("/opt/my-kotlin".into()),
                ..LspServerPref::default()
            }],
            trusted: Vec::new(),
        };
        let mine = effective(&prefs);
        let mine = mine.iter().find(|s| s.id == "kotlin").expect("kotlin");
        assert!(resolve(mine, None, only("kotlin-language-server")).is_none());
    }

    #[test]
    fn an_alternative_that_runs_is_a_fallback_until_termwire_installs_the_server() {
        let list = effective(&LspPrefs::default());
        let kotlin = list.into_iter().find(|s| s.id == "kotlin").expect("kotlin");
        assert!(!kotlin.fallback);
        let fwcd = |c: &str| {
            (c == "kotlin-language-server").then(|| PathBuf::from(format!("/usr/local/bin/{c}")))
        };
        // Only fwcd's server: it runs, and says it is a fallback.
        let s = locate(kotlin.clone(), None, fwcd);
        assert!(s.fallback);
        assert_eq!(s.command, "kotlin-language-server");
        assert!(s.args.is_empty());
        assert_eq!(s.source, Some(LspSource::Path));
        assert_eq!(
            s.path.as_deref(),
            Some("/usr/local/bin/kotlin-language-server")
        );
        // Termwire's install wins over it.
        let managed = ManagedCommand {
            program: PathBuf::from("/data/lsp/kotlin/271.3588.0/bin/intellij-server"),
            args: vec!["--stdio".into()],
            version: "271.3588.0".into(),
        };
        let s = locate(kotlin.clone(), Some(managed), fwcd);
        assert!(!s.fallback);
        assert_eq!(s.command, "kotlin-lsp");
        assert_eq!(s.source, Some(LspSource::Managed));
        // JetBrains' server on the PATH is no fallback.
        let s = locate(kotlin.clone(), None, |c: &str| {
            Some(PathBuf::from(format!("/opt/homebrew/bin/{c}")))
        });
        assert!(!s.fallback);
        assert_eq!(s.command, "kotlin-lsp");
        // Nothing installed.
        let s = locate(kotlin, None, |_: &str| None);
        assert!(!s.fallback);
        assert!(s.path.is_none() && s.source.is_none());
    }

    #[test]
    fn termwire_installs_kotlin_lsp_with_its_own_java() {
        let k = known("kotlin").expect("kotlin");
        assert!(
            k.needs.is_none(),
            "the managed server brings its Java runtime"
        );
        let m = catalog::managed("kotlin").expect("managed kotlin");
        assert_eq!(m.args, k.args);
    }
}
