// SPDX-License-Identifier: GPL-3.0-or-later
//! Language servers for the editor: completion, diagnostics, go to definition and the rest
//! for files on this device, from servers installed on it (rust-analyzer, gopls, pyright…).
//!
//! * Only servers of the known list (or the user's own entries in the device-only settings
//!   document `editor-lsp`) can be started, by id: the UI never passes a command line.
//! * A server starts only for a folder the user trusted (`trusted` in the same document):
//!   language servers may run code from the project (build scripts, plugins).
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
}

const KNOWN: &[Known] = &[
    Known {
        id: "rust-analyzer",
        name: "rust-analyzer",
        languages: &["rust"],
        command: "rust-analyzer",
        args: &[],
    },
    Known {
        id: "typescript",
        name: "TypeScript",
        languages: &["typescript", "javascript"],
        command: "typescript-language-server",
        args: &["--stdio"],
    },
    Known {
        id: "pyright",
        name: "Pyright",
        languages: &["python"],
        command: "pyright-langserver",
        args: &["--stdio"],
    },
    Known {
        id: "pylsp",
        name: "python-lsp-server",
        languages: &["python"],
        command: "pylsp",
        args: &[],
    },
    Known {
        id: "gopls",
        name: "gopls",
        languages: &["go"],
        command: "gopls",
        args: &[],
    },
    Known {
        id: "clangd",
        name: "clangd",
        languages: &["c", "cpp", "objective-c"],
        command: "clangd",
        args: &[],
    },
    Known {
        id: "bash",
        name: "Bash Language Server",
        languages: &["shell"],
        command: "bash-language-server",
        args: &["start"],
    },
    Known {
        id: "yaml",
        name: "YAML Language Server",
        languages: &["yaml"],
        command: "yaml-language-server",
        args: &["--stdio"],
    },
    Known {
        id: "lua",
        name: "Lua Language Server",
        languages: &["lua"],
        command: "lua-language-server",
        args: &[],
    },
    Known {
        id: "marksman",
        name: "Marksman",
        languages: &["markdown"],
        command: "marksman",
        args: &["server"],
    },
    Known {
        id: "taplo",
        name: "Taplo",
        languages: &["toml"],
        command: "taplo",
        args: &["lsp", "stdio"],
    },
    Known {
        id: "jdtls",
        name: "Eclipse JDT",
        languages: &["java"],
        command: "jdtls",
        args: &[],
    },
    Known {
        id: "csharp",
        name: "csharp-ls",
        languages: &["csharp"],
        command: "csharp-ls",
        args: &[],
    },
    Known {
        id: "php",
        name: "Intelephense",
        languages: &["php"],
        command: "intelephense",
        args: &["--stdio"],
    },
    Known {
        id: "ruby",
        name: "Ruby LSP",
        languages: &["ruby"],
        command: "ruby-lsp",
        args: &[],
    },
    Known {
        id: "kotlin",
        name: "Kotlin",
        languages: &["kotlin"],
        command: "kotlin-language-server",
        args: &[],
    },
    Known {
        id: "terraform",
        name: "terraform-ls",
        languages: &["hcl"],
        command: "terraform-ls",
        args: &["serve"],
    },
    Known {
        id: "zls",
        name: "zls",
        languages: &["zig"],
        command: "zls",
        args: &[],
    },
    Known {
        id: "dockerfile",
        name: "Dockerfile",
        languages: &["dockerfile"],
        command: "docker-langserver",
        args: &["--stdio"],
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
    /// Where the command was found; `None` when it is not installed.
    pub path: Option<String>,
    /// One of the built-in servers (removing the user's entry restores it).
    pub builtin: bool,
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
    input: mpsc::Sender<String>,
    kill: Option<tokio::sync::oneshot::Sender<()>>,
}

/// Running servers by session id.
#[derive(Default)]
pub struct LspState {
    running: Arc<Mutex<HashMap<String, Running>>>,
    /// Server processes not yet reaped (also those already asked to stop).
    alive: Arc<std::sync::atomic::AtomicUsize>,
}

impl LspState {
    /// Stops every server (vault lock, app exit).
    pub fn stop_all(&self) {
        for (_, mut r) in self.running.lock().drain() {
            if let Some(k) = r.kill.take() {
                let _ = k.send(());
            }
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

/// Finds `command` on `PATH` (with `PATHEXT` on Windows); absolute paths are taken as they are.
fn find_command(command: &str) -> Option<PathBuf> {
    let p = Path::new(command);
    if p.is_absolute() {
        return p.is_file().then(|| p.to_path_buf());
    }
    if command.contains(['/', '\\']) {
        return None;
    }
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .map(str::to_owned)
            .collect()
    } else {
        vec![String::new()]
    };
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let candidate = dir.join(format!("{command}{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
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
            builtin: true,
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
                builtin: false,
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

/// Whether `root` is a trusted folder or inside one.
fn trusted(prefs: &LspPrefs, root: &Path) -> bool {
    let root = comparable(root);
    prefs.trusted.iter().any(|t| {
        let t = Path::new(t);
        t.is_absolute() && root.starts_with(comparable(t))
    })
}

/// `path` as it is compared with trusted folders: canonical where it exists (symlinks resolved,
/// without Windows' `\\?\` prefix, which the trusted list never has), and in lower case on
/// Windows, whose paths ignore case.
fn comparable(path: &Path) -> PathBuf {
    let path = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if cfg!(windows) {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    } else {
        path
    }
}

/// The language servers the editor can use, and whether each is installed.
#[tauri::command]
#[specta::specta]
pub async fn lsp_servers(app: AppHandle) -> CmdResult<Vec<LspServerInfo>> {
    let list = effective(&prefs(&app));
    tauri::async_runtime::spawn_blocking(move || {
        list.into_iter()
            .map(|mut s| {
                s.path = find_command(&s.command).map(|p| p.to_string_lossy().into_owned());
                s
            })
            .collect()
    })
    .await
    .map_err(|e| CmdError::internal(e.to_string()))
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
    if lsp.running.lock().len() >= MAX_RUNNING {
        return Err(CmdError::invalid("too many language servers are running"));
    }
    let program = find_command(&server.command).ok_or_else(|| {
        CmdError::not_found(format!(
            "{} is not installed (not found on PATH)",
            server.command
        ))
    })?;
    let mut cmd = if cfg!(windows)
        && program
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
    {
        // npm installs language servers as .cmd shims, which only cmd.exe runs.
        let mut c = tokio::process::Command::new("cmd");
        c.arg("/C").arg(&program);
        c
    } else {
        tokio::process::Command::new(&program)
    };
    cmd.args(&server.args)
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
    lsp.running.lock().insert(
        id.clone(),
        Running {
            input,
            kill: Some(kill),
        },
    );

    tauri::async_runtime::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if stdin.write_all(&frame(&msg)).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });
    let log = channel.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let line: String = line.chars().take(2000).collect();
            if log.send(LspEvent::Log { line }).is_err() {
                break;
            }
        }
    });
    let running = lsp.running.clone();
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
        let _ = child.start_kill();
        let code = child.wait().await.ok().and_then(|s| s.code());
        alive.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
        running.lock().remove(&session);
        let _ = channel.send(LspEvent::Exit { code });
    });
    Ok(id)
}

/// Sends a JSON-RPC message to server session `session`.
#[tauri::command]
#[specta::specta]
pub async fn lsp_send(lsp: State<'_, LspState>, session: String, message: String) -> CmdResult<()> {
    let input = lsp
        .running
        .lock()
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
    if let Some(mut r) = lsp.running.lock().remove(&session)
        && let Some(k) = r.kill.take()
    {
        let _ = k.send(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn finds_commands_on_path_only_by_name() {
        assert!(find_command("definitely-not-a-command-termwire").is_none());
        assert!(find_command("../evil").is_none());
    }
}
