// SPDX-License-Identifier: GPL-3.0-or-later
//! One `tw` request: read from its folder on the terminal's machine, checked, run through the
//! agent tools as caller `tw`, and answered into the folder (see [`term_intel::control`]).

use serde_json::{Value, json};
use sftp_engine::{EntryKind, FileSystem, WriteMode};
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::Duration;
use tauri::Manager;
use term_intel::Notice;
use term_intel::control::{
    self, Command, EXIT_ERROR, EXIT_TIMEOUT, EXIT_USAGE, EXIT_WAIT_FAILED, KeyScope, REQUEST_FILE,
    STDIN_FILE,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::broadcast::error::RecvError;

use super::{ControlEvent, SessionControl};
use crate::agent::AgentState;
use crate::agent::tools::{AgentHandler, Caller, CallerTerminal};
use crate::sessions::SessionManager;

/// Answer chunks the shell may leave unread before Termwire waits for it.
const UNREAD_CHUNKS: u32 = 8;
/// How long an unread chunk may stay before the reader counts as gone.
const READER_GONE: Duration = Duration::from_mins(1);
/// How often `tw events` checks, while nothing happens, that its reader is still there.
const HEARTBEAT: Duration = Duration::from_secs(20);

/// Handles the request in `dir` of the terminal of `ctl`.
pub(super) async fn handle(ctl: &Arc<SessionControl>, dir: &str) {
    let Some(fs) = file_system(&ctl.app, &ctl.id) else {
        log::debug!("tw request in terminal {}: no file channel", ctl.id);
        return;
    };
    let (argv, scope) = match take_request(fs.as_ref(), dir, &ctl.key, &ctl.link_key).await {
        Ok(taken) => taken,
        Err(e) => {
            // Not the shell's: whoever printed the report gets no answer.
            log::debug!("tw request in terminal {} ignored: {e}", ctl.id);
            return;
        }
    };
    let mut reply = Reply {
        fs,
        dir: dir.to_owned(),
        next: 1,
        gone: false,
    };
    let (code, message) = match control::parse_command(&argv) {
        // `termwire-browser` (the key for links) may only open links.
        Ok(cmd) if scope == KeyScope::Links && !matches!(cmd, Command::Open { .. }) => (
            EXIT_ERROR,
            Some("this key only opens links (use tw in the terminal)".into()),
        ),
        Ok(cmd) => {
            let stdin = if matches!(cmd, Command::Send { text: None, .. }) {
                read_stdin(reply.fs.as_ref(), dir).await
            } else {
                Ok(None)
            };
            match stdin {
                Ok(stdin) => run(ctl, cmd, stdin, &mut reply).await,
                Err(e) => (EXIT_USAGE, Some(e)),
            }
        }
        Err(e) => (EXIT_USAGE, Some(e.0)),
    };
    reply
        .exit(code, message.map(|m| format!("tw: {}", for_tw(&m))))
        .await;
}

/// Where the files of terminal `id` are: this computer for a local shell (not WSL's, whose
/// files are elsewhere), else the session's own file channel.
fn file_system(app: &tauri::AppHandle, id: &str) -> Option<Arc<dyn FileSystem>> {
    let (info, _) = app.state::<SessionManager>().get(id)?;
    if info.kind == "local" {
        if info.wsl_distro.is_some() || !cfg!(desktop) {
            return None;
        }
        return Some(Arc::new(sftp_engine::Local));
    }
    app.state::<crate::commands::complete::CompletionState>()
        .session_fs(id)
}

/// Reads the request in `dir` and, if it carries `key` or `link_key`, deletes it (the shell
/// takes that as "received") and returns its arguments and which key it carries. Anything
/// else is left alone.
async fn take_request(
    fs: &dyn FileSystem,
    dir: &str,
    key: &str,
    link_key: &str,
) -> Result<(Vec<String>, KeyScope), String> {
    let folder = fs.lstat(dir).await.map_err(|e| e.to_string())?;
    if folder.kind != EntryKind::Dir {
        return Err("not a folder".into());
    }
    let path = fs.join(dir, REQUEST_FILE).map_err(|e| e.to_string())?;
    let entry = fs.lstat(&path).await.map_err(|e| e.to_string())?;
    if entry.kind != EntryKind::File || entry.size > control::MAX_REQUEST_BYTES as u64 {
        return Err("no request file".into());
    }
    let data = read_at_most(fs, &path, control::MAX_REQUEST_BYTES).await?;
    let taken = control::parse_request_scoped(&data, key, link_key).map_err(|e| e.to_string())?;
    fs.remove_file(&path).await.map_err(|e| e.to_string())?;
    Ok(taken)
}

async fn read_at_most(fs: &dyn FileSystem, path: &str, max: usize) -> Result<Vec<u8>, String> {
    let mut reader = fs.open_read(path, 0).await.map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    (&mut reader)
        .take(max as u64 + 1)
        .read_to_end(&mut data)
        .await
        .map_err(|e| e.to_string())?;
    Ok(data)
}

/// The text piped to `tw send`, if any.
async fn read_stdin(fs: &dyn FileSystem, dir: &str) -> Result<Option<String>, String> {
    let path = fs.join(dir, STDIN_FILE).map_err(|e| e.to_string())?;
    match fs.lstat(&path).await {
        Ok(e) if e.kind == EntryKind::File => {}
        _ => return Ok(None),
    }
    let data = read_at_most(fs, &path, control::MAX_TEXT_BYTES).await?;
    if data.len() > control::MAX_TEXT_BYTES {
        return Err(format!(
            "tw send: standard input is longer than {} KiB",
            control::MAX_TEXT_BYTES / 1024
        ));
    }
    String::from_utf8(data)
        .map(Some)
        .map_err(|_| "tw send: standard input is not UTF-8 text".to_owned())
}

/// The answer, written into the request folder.
struct Reply {
    fs: Arc<dyn FileSystem>,
    dir: String,
    next: u32,
    /// The shell stopped reading (interrupted, its folder gone).
    gone: bool,
}

impl Reply {
    /// Writes `name` under another name first, then renames it, so the shell never sees half.
    async fn put(&self, name: &str, text: &str) -> Result<(), String> {
        let fs = self.fs.as_ref();
        let tmp = fs
            .join(&self.dir, &format!(".{name}"))
            .map_err(|e| e.to_string())?;
        let path = fs.join(&self.dir, name).map_err(|e| e.to_string())?;
        let mut w = fs
            .open_write(&tmp, WriteMode::Truncate)
            .await
            .map_err(|e| e.to_string())?;
        w.write_all(text.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        w.shutdown().await.map_err(|e| e.to_string())?;
        fs.rename(&tmp, &path).await.map_err(|e| e.to_string())
    }

    /// Prints `text` on the shell's standard output; `false` once the shell is gone.
    async fn out(&mut self, text: &str) -> bool {
        if self.gone {
            return false;
        }
        if text.is_empty() {
            return true;
        }
        // The shell prints and deletes chunks in order: wait while it is far behind.
        if self.next > UNREAD_CHUNKS {
            let old = format!("o.{}", self.next - UNREAD_CHUNKS);
            let Ok(old) = self.fs.join(&self.dir, &old) else {
                self.gone = true;
                return false;
            };
            let deadline = tokio::time::Instant::now() + READER_GONE;
            while self.fs.lstat(&old).await.is_ok() {
                if tokio::time::Instant::now() >= deadline {
                    self.gone = true;
                    return false;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
        let name = format!("o.{}", self.next);
        if let Err(e) = self.put(&name, text).await {
            log::debug!("tw answer: {e}");
            self.gone = true;
            return false;
        }
        self.next += 1;
        true
    }

    /// Whether the shell still waits (its folder is there).
    async fn alive(&mut self) -> bool {
        if !self.gone && self.fs.lstat(&self.dir).await.is_err() {
            self.gone = true;
        }
        !self.gone
    }

    /// Ends the answer: the exit status, and a message for standard error.
    async fn exit(&mut self, code: i32, message: Option<String>) {
        if self.gone {
            return;
        }
        let mut text = code.to_string();
        text.push('\n');
        if let Some(m) = message {
            text.push_str(m.trim_end());
            text.push('\n');
        }
        if let Err(e) = self.put(control::EXIT_FILE, &text).await {
            log::debug!("tw answer: {e}");
        }
    }
}

/// Messages of the tools speak to agents: for `tw`, the commands are `tw`'s.
fn for_tw(message: &str) -> String {
    message
        .replace("available to agents", "available to tw")
        .replace("(see list_terminals)", "(see tw ls)")
        .replace("an id from list_terminals", "an id from tw ls")
}

/// The caller `tw` in terminal `ctl` is.
fn caller(ctl: &SessionControl) -> Option<Caller> {
    let (info, _) = ctl.app.state::<SessionManager>().get(&ctl.id)?;
    let host = info.host_id.as_deref().and_then(|id| {
        ctl.app
            .state::<crate::state::AppState>()
            .with_vault(|v| Ok(v.get::<core_model::Host>(id)?))
            .ok()
            .flatten()
            .map(|h| {
                if h.label.is_empty() {
                    h.address
                } else {
                    h.label
                }
            })
    });
    Some(Caller {
        client: "tw".to_owned(),
        connection: ctl.connection(),
        terminal: Some(CallerTerminal {
            id: ctl.id.clone(),
            label: info.label,
            host,
        }),
    })
}

/// Runs `cmd` for terminal `ctl`; returns the exit status and a message for standard error.
async fn run(
    ctl: &Arc<SessionControl>,
    cmd: Command,
    stdin: Option<String>,
    reply: &mut Reply,
) -> (i32, Option<String>) {
    let fail = if cmd.waits() {
        EXIT_WAIT_FAILED
    } else {
        EXIT_ERROR
    };
    let Some(caller) = caller(ctl) else {
        return (fail, Some("the terminal closed".into()));
    };
    let state = ctl.app.state::<Arc<AgentState>>().inner().clone();
    let handler = AgentHandler::new(ctl.app.clone(), state.clone());
    let me = ctl.id.clone();
    let target = |t: Option<String>| t.unwrap_or_else(|| me.clone());
    let json_out = cmd.json();
    let call = |name: &'static str, args: Value| {
        let handler = &handler;
        let caller = &caller;
        async move { handler.invoke(caller, name, args).await }
    };
    match cmd {
        // The shell's own command, sent to the background: no tool and no approval, as typing
        // it at the prompt needs none.
        Command::Background(bg) => background(ctl, bg).await,
        Command::Help => {
            reply.out(control::USAGE).await;
            (0, None)
        }
        Command::Ls { json } => match call("list_terminals", json!({})).await {
            Ok(v) => {
                let text = if json {
                    pretty(&mark_current(v, &me))
                } else {
                    ls_table(&v, &me)
                };
                reply.out(&text).await;
                (0, None)
            }
            Err(e) => (fail, Some(e)),
        },
        Command::Capture {
            target: t,
            lines,
            blocks,
            json,
        } => {
            let args = match blocks {
                Some(n) => json!({ "terminal": target(t), "commands": n }),
                None => json!({ "terminal": target(t), "lines": lines.unwrap_or(50) }),
            };
            match call("read_terminal", args).await {
                Ok(v) => {
                    let text = if json {
                        pretty(&v)
                    } else {
                        capture_text(&v, blocks.is_some())
                    };
                    reply.out(&text).await;
                    (0, None)
                }
                Err(e) => (fail, Some(e)),
            }
        }
        Command::Send {
            target: t,
            text,
            submit,
            json,
        } => {
            let Some(text) = text.or(stdin).filter(|t| !t.is_empty() || submit) else {
                return (
                    EXIT_USAGE,
                    Some("tw send: nothing to send (give TEXT, or pipe it in)".into()),
                );
            };
            if let Err(e) = control::check_text(&text) {
                return (EXIT_USAGE, Some(e.0));
            }
            let keys: Vec<&str> = if submit { vec!["enter"] } else { Vec::new() };
            let args = json!({ "terminal": target(t), "text": text, "keys": keys });
            done(call("send_keys", args).await, json, reply, fail).await
        }
        Command::Key {
            target: t,
            keys,
            json,
        } => {
            let args = json!({ "terminal": target(t), "keys": keys });
            done(call("send_keys", args).await, json, reply, fail).await
        }
        Command::Open { links, json } => {
            done(handler.open_links(&caller, links).await, json, reply, fail).await
        }
        Command::Close { target: t, json } => {
            let args = json!({ "terminal": t });
            done(call("close_terminal", args).await, json, reply, fail).await
        }
        Command::Wait {
            target: t,
            timeout,
            json,
        } => {
            let Some(t) = t else {
                return (
                    EXIT_WAIT_FAILED,
                    Some("tw wait: name the terminal to wait for with -t (see tw ls)".into()),
                );
            };
            if handler.terminal(&t).is_ok_and(|x| x.id == me) {
                return (
                    EXIT_WAIT_FAILED,
                    Some("tw wait: this terminal runs tw wait itself; name another with -t".into()),
                );
            }
            let ms = timeout.unwrap_or(control::MAX_WAIT).as_millis();
            let args =
                json!({ "terminal": t, "timeout_ms": u64::try_from(ms).unwrap_or(u64::MAX) });
            match call("wait_for_command", args).await {
                Ok(v) => {
                    if json {
                        reply.out(&pretty(&v)).await;
                    }
                    waited(&v)
                }
                Err(e) => (EXIT_WAIT_FAILED, Some(e)),
            }
        }
        Command::Run(r) => {
            let caller_cwd = ctl
                .app
                .state::<SessionManager>()
                .get(&me)
                .and_then(|(_, b)| b.lock().cwd().map(str::to_owned));
            let cwd = match (r.cwd, caller_cwd) {
                (Some(c), base) => Some(resolve_dir(&c, base.as_deref())),
                (None, base) => base,
            };
            let mut args = json!({
                "command": r.command,
                "terminal": me,
                "label": r.label,
                "cwd": cwd,
                "focus": r.focus,
                "keep_open": r.keep_open,
            });
            if let Some(map) = args.as_object_mut() {
                if let Some(s) = r.split {
                    map.insert("split".into(), json!(s.name()));
                }
                if r.wait {
                    let ms = r.timeout.unwrap_or(control::MAX_WAIT).as_millis();
                    map.insert(
                        "wait_ms".into(),
                        json!(u64::try_from(ms).unwrap_or(u64::MAX)),
                    );
                }
            }
            match call("run_in_terminal", args).await {
                Ok(v) => {
                    if json_out {
                        reply.out(&pretty(&v)).await;
                    } else {
                        let id = v["terminal"].as_str().unwrap_or_default();
                        reply.out(&format!("{id}\n")).await;
                    }
                    if r.wait { waited(&v) } else { (0, None) }
                }
                Err(e) => (fail, Some(e)),
            }
        }
        Command::Events { target: t, json } => {
            let t = target(t);
            let watched = match call("watch_terminal", json!({ "terminal": t })).await {
                Ok(v) => v["terminal"].as_str().unwrap_or_default().to_owned(),
                Err(e) => return (fail, Some(e)),
            };
            let Some(target) = ctl.app.state::<SessionManager>().control(&watched) else {
                return (fail, Some("the terminal closed".into()));
            };
            follow(&target, &watched, json, &state, reply).await
        }
    }
}

/// Starts the hidden shell for a command the shell of `ctl` sends to the background.
async fn background(
    ctl: &Arc<SessionControl>,
    bg: term_intel::background::Background,
) -> (i32, Option<String>) {
    let Some(place) = ctl.place() else {
        return (
            EXIT_ERROR,
            Some("this terminal runs no background blocks".into()),
        );
    };
    let Some((sink, size)) = ctl.app.state::<SessionManager>().for_job(&ctl.id) else {
        return (EXIT_ERROR, Some("the terminal closed".into()));
    };
    match crate::sessions::jobs::start(&ctl.app, &ctl.id, sink, place, size, bg).await {
        Ok(()) => (0, None),
        Err(e) => (EXIT_ERROR, Some(e.message)),
    }
}

/// The answer of a command that prints nothing (or, with `--json`, the result).
async fn done(
    result: Result<Value, String>,
    json: bool,
    reply: &mut Reply,
    fail: i32,
) -> (i32, Option<String>) {
    match result {
        Ok(v) => {
            if json {
                reply.out(&pretty(&v)).await;
            }
            (0, None)
        }
        Err(e) => (fail, Some(e)),
    }
}

/// The exit status of `tw wait` and `tw run --wait` for a `wait_for_command`-like result.
fn waited(v: &Value) -> (i32, Option<String>) {
    if v["finished"] == true {
        return match v["exit_status"].as_i64() {
            Some(s) => (control::exit_code(s), None),
            None if v["idle"] == true => (0, None),
            None => (
                EXIT_WAIT_FAILED,
                Some("the command ended without an exit status".into()),
            ),
        };
    }
    if v["timed_out"] == true {
        return (EXIT_TIMEOUT, Some("the command is still running".into()));
    }
    let note = v["note"].as_str().unwrap_or("the command did not finish");
    (EXIT_WAIT_FAILED, Some(note.to_owned()))
}

fn pretty(v: &Value) -> String {
    let mut s = serde_json::to_string_pretty(v).unwrap_or_default();
    s.push('\n');
    s
}

/// `--cwd DIR` relative to the calling terminal's folder.
fn resolve_dir(dir: &str, base: Option<&str>) -> String {
    let b = dir.as_bytes();
    let absolute = dir.starts_with(['/', '~', '\\'])
        || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':');
    match base {
        Some(base) if !absolute => {
            let sep = if base.contains('\\') && !base.contains('/') {
                '\\'
            } else {
                '/'
            };
            format!("{}{sep}{dir}", base.trim_end_matches(['/', '\\']))
        }
        _ => dir.to_owned(),
    }
}

/// `list_terminals` with the calling terminal marked (`"current": true`).
fn mark_current(mut v: Value, me: &str) -> Value {
    if let Some(list) = v["terminals"].as_array_mut() {
        for t in list {
            let current = t["id"] == me;
            if let Some(map) = t.as_object_mut() {
                map.insert("current".into(), json!(current));
            }
        }
    }
    v
}

/// `tw ls`: one terminal a line, the calling one marked with `*`.
fn ls_table(v: &Value, me: &str) -> String {
    let empty = Vec::new();
    let list = v["terminals"].as_array().unwrap_or(&empty);
    let width = list
        .iter()
        .map(|t| t["label"].as_str().unwrap_or_default().chars().count())
        .max()
        .unwrap_or(0)
        .clamp(5, 24);
    let mut out = format!(
        "ID         {:<width$}  STATUS   FOLDER / RUNNING\n",
        "LABEL"
    );
    for t in list {
        let id = t["id"].as_str().unwrap_or_default();
        let short: String = id.chars().take(8).collect();
        let mark = if id == me { '*' } else { ' ' };
        let label: String = t["label"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(24)
            .collect();
        let status = t["status"].as_str().unwrap_or("unknown");
        let cwd = t["cwd"].as_str().unwrap_or("-");
        let running = t["running"]
            .as_str()
            .map(|r| format!("  $ {r}"))
            .unwrap_or_default();
        let _ = writeln!(
            out,
            "{short} {mark} {label:<width$}  {status:<7}  {cwd}{running}"
        );
    }
    out
}

/// `tw capture`: the plain lines, or each command with its output and exit status.
fn capture_text(v: &Value, blocks: bool) -> String {
    if !blocks || v["commands_tracked"] != true {
        let mut text = v["output"].as_str().unwrap_or_default().to_owned();
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        return text;
    }
    let mut out = String::new();
    for c in v["commands"].as_array().into_iter().flatten() {
        out.push_str("$ ");
        out.push_str(c["command"].as_str().unwrap_or_default());
        out.push('\n');
        let output = c["output"].as_str().unwrap_or_default();
        if !output.is_empty() {
            out.push_str(output);
            out.push('\n');
        }
        match (c["finished"].as_bool(), c["exit_status"].as_i64()) {
            (Some(false), _) => out.push_str("[running]\n"),
            (_, Some(s)) => {
                let _ = writeln!(out, "[exit {s}]");
            }
            _ => out.push_str("[done]\n"),
        }
    }
    out
}

/// `tw events`: prints the events of terminal `target` until it closes, the shell stops
/// reading, or terminal control is turned off.
async fn follow(
    target: &SessionControl,
    id: &str,
    json: bool,
    state: &AgentState,
    reply: &mut Reply,
) -> (i32, Option<String>) {
    let mut rx = target.subscribe();
    // A terminal that closed before following started.
    if target.app.state::<SessionManager>().get(id).is_none() {
        reply
            .out(&event_line(id, &ControlEvent::Closed, json, false))
            .await;
        return (0, None);
    }
    loop {
        let Ok(first) = tokio::time::timeout(HEARTBEAT, rx.recv()).await else {
            if !reply.alive().await {
                return (130, None);
            }
            if !state.settings().terminal_control {
                return (EXIT_ERROR, Some("terminal control was turned off".into()));
            }
            continue;
        };
        let redact = state.settings().redact_secrets;
        let mut text = String::new();
        let mut closed = false;
        let mut push = |r: Result<ControlEvent, RecvError>, text: &mut String| match r {
            Ok(e) => {
                closed |= matches!(e, ControlEvent::Closed);
                text.push_str(&event_line(id, &e, json, redact));
                true
            }
            Err(RecvError::Lagged(n)) => {
                if json {
                    let missed = json!({ "type": "missed", "terminal": id, "count": n });
                    let _ = writeln!(text, "{missed}");
                } else {
                    let _ = writeln!(text, "missed {n} events");
                }
                true
            }
            Err(RecvError::Closed) => {
                closed = true;
                false
            }
        };
        push(first, &mut text);
        // What came meanwhile goes in the same chunk.
        while text.len() < 64 * 1024 {
            match rx.try_recv() {
                Ok(e) => {
                    push(Ok(e), &mut text);
                }
                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(n)) => {
                    push(Err(RecvError::Lagged(n)), &mut text);
                }
                Err(_) => break,
            }
        }
        if !reply.out(&text).await {
            return (130, None);
        }
        if closed {
            return (0, None);
        }
    }
}

fn event_line(terminal: &str, e: &ControlEvent, json: bool, redact: bool) -> String {
    let command = |c: &str| {
        if redact {
            term_intel::redact::redact(c)
        } else {
            c.to_owned()
        }
    };
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let (value, text) = match e {
        ControlEvent::Notice(Notice::CommandStarted { id, command: c }) => (
            json!({ "type": "command_started", "block": id, "command": command(c) }),
            format!("started  {}", command(c)),
        ),
        ControlEvent::Notice(Notice::CommandFinished {
            id,
            command: c,
            exit,
        }) => (
            json!({ "type": "command_finished", "block": id, "command": command(c), "exit_status": exit }),
            format!(
                "finished {} {}",
                exit.map_or_else(|| "?".to_owned(), |e| e.to_string()),
                command(c)
            ),
        ),
        ControlEvent::Notice(Notice::Bell) => (json!({ "type": "bell" }), "bell".to_owned()),
        ControlEvent::Notice(Notice::Cwd(p)) => {
            (json!({ "type": "cwd", "path": p }), format!("cwd      {p}"))
        }
        ControlEvent::Notice(Notice::Control(_)) => return String::new(),
        ControlEvent::Closed => (json!({ "type": "closed" }), "closed".to_owned()),
    };
    if json {
        let mut v = value;
        if let Some(map) = v.as_object_mut() {
            map.insert("terminal".into(), json!(terminal));
            map.insert("at".into(), json!(at));
        }
        format!("{v}\n")
    } else {
        format!("{text}\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_are_relative_to_the_terminal() {
        assert_eq!(resolve_dir("sub", Some("/srv/app")), "/srv/app/sub");
        assert_eq!(resolve_dir("/etc", Some("/srv/app")), "/etc");
        assert_eq!(resolve_dir("~/x", Some("/srv")), "~/x");
        assert_eq!(resolve_dir("sub", Some(r"C:\work")), r"C:\work\sub");
        assert_eq!(resolve_dir(r"D:\x", Some(r"C:\work")), r"D:\x");
        assert_eq!(resolve_dir("sub", None), "sub");
    }

    #[test]
    fn exit_statuses_of_waits() {
        assert_eq!(
            waited(&json!({ "finished": true, "exit_status": 3 })),
            (3, None)
        );
        assert_eq!(
            waited(&json!({ "finished": true, "idle": true, "exit_status": null })).0,
            0
        );
        assert_eq!(
            waited(&json!({ "finished": false, "timed_out": true })).0,
            EXIT_TIMEOUT
        );
        assert_eq!(
            waited(&json!({ "finished": false, "closed": true })).0,
            EXIT_WAIT_FAILED
        );
        assert_eq!(
            waited(&json!({ "finished": true, "exit_status": null })).0,
            EXIT_WAIT_FAILED
        );
        assert_eq!(
            waited(&json!({ "finished": true, "exit_status": 300 })).0,
            1
        );
    }

    #[test]
    fn terminal_lists_and_captures_read_well() {
        let v = json!({ "terminals": [
            { "id": "0193aaaa-1111", "label": "Local", "status": "idle", "cwd": "/home/me" },
            { "id": "0193bbbb-2222", "label": "build", "status": "running", "cwd": "/srv", "running": "make" },
        ]});
        let t = ls_table(&v, "0193aaaa-1111");
        let lines: Vec<&str> = t.lines().collect();
        assert_eq!(lines[0], "ID         LABEL  STATUS   FOLDER / RUNNING");
        assert_eq!(lines[1], "0193aaaa * Local  idle     /home/me");
        assert_eq!(lines[2], "0193bbbb   build  running  /srv  $ make");
        assert_eq!(
            mark_current(v, "0193bbbb-2222")["terminals"][1]["current"],
            true
        );
        let c = json!({ "commands_tracked": true, "commands": [
            { "command": "make", "output": "ok", "finished": true, "exit_status": 0 },
            { "command": "sleep 9", "output": "", "finished": false, "exit_status": null },
        ]});
        assert_eq!(
            capture_text(&c, true),
            "$ make\nok\n[exit 0]\n$ sleep 9\n[running]\n"
        );
        assert_eq!(capture_text(&json!({ "output": "a\nb" }), false), "a\nb\n");
        assert_eq!(
            for_tw("no open terminal 'x' is available to agents (see list_terminals)"),
            "no open terminal 'x' is available to tw (see tw ls)"
        );
    }

    #[test]
    fn events_read_as_lines() {
        let started = ControlEvent::Notice(Notice::CommandStarted {
            id: 4,
            command: "echo 'Authorization: Bearer abcdefghijklmnop'".into(),
        });
        let line = event_line("t1", &started, true, true);
        let v: Value = serde_json::from_str(line.trim()).unwrap_or_default();
        assert_eq!(v["type"], "command_started");
        assert_eq!(v["terminal"], "t1");
        assert!(!line.contains("abcdefghijklmnop"), "{line}");
        let finished = ControlEvent::Notice(Notice::CommandFinished {
            id: 4,
            command: "make".into(),
            exit: Some(2),
        });
        assert_eq!(
            event_line("t1", &finished, false, false),
            "finished 2 make\n"
        );
        assert_eq!(
            event_line("t1", &ControlEvent::Closed, false, false),
            "closed\n"
        );
        assert_eq!(
            event_line(
                "t1",
                &ControlEvent::Notice(Notice::Control("/x".into())),
                true,
                false
            ),
            ""
        );
    }
}
