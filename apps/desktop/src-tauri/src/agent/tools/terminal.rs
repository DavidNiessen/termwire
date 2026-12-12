// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal control shared by agents (MCP) and `tw` in terminals: running a command in a new
//! terminal (`run_in_terminal`), typing text and keys (`send_keys`), waiting for a command
//! (`wait_for_command`) and closing a terminal (`close_terminal`).
//!
//! New terminals are opened by the UI, like any tab or split (see [`RunTerminalRequest`]); the
//! command is typed at the new shell's first prompt, once shell integration reports it, so its
//! end and exit status are known.

use core_model::Host;
use serde::Deserialize;
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::time::Duration;
use tauri::{Emitter, Manager};
use term_intel::control::{self, Split};

use super::{
    AgentHandler, Caller, MAX_TERMINAL_OUTPUT, Terminal, args, command_text, label, reviewable,
    screen,
};
use crate::agent::{
    CLOSE_TERMINAL_EVENT, RUN_TERMINAL_EVENT, RunState, RunTerminalRequest, TYPE_AT_PROMPT_EVENT,
    TypeAtPrompt,
};
use crate::sessions::{Input, SessionManager};

/// How long the UI may take to open a terminal (an SSH login may ask for a password or a host
/// key first).
const OPEN_TIMEOUT: Duration = Duration::from_mins(3);
/// How long a new shell may take to show its first prompt with shell integration.
const PROMPT_TIMEOUT: Duration = Duration::from_secs(45);
const POLL: Duration = Duration::from_millis(150);

/// A checked `run_in_terminal` call.
pub(crate) struct RunPlan {
    /// Open the new terminal like this one (and split it).
    pub anchor: Option<Terminal>,
    /// Without an anchor: this saved host (`None` and no anchor: a local shell).
    pub host: Option<Host>,
    pub command: String,
    pub split: Option<Split>,
    pub label: Option<String>,
    pub cwd: Option<String>,
    pub focus: bool,
    pub keep_open: bool,
    /// Wait this long for the command to end (`None`: return once it is typed).
    pub wait: Option<Duration>,
}

impl RunPlan {
    /// What "Allow for this session" covers: new terminals at the same place.
    pub fn place_key(&self) -> String {
        match (&self.anchor, &self.host) {
            (Some(a), _) => a
                .info
                .host_id
                .clone()
                .unwrap_or_else(|| format!("{}:{}", a.info.kind, a.id)),
            (None, Some(h)) => h.id.to_string(),
            (None, None) => "local".to_owned(),
        }
    }

    /// Where the new terminal opens, for the approval dialog.
    fn place(&self) -> String {
        let at = match (&self.anchor, &self.host) {
            (Some(a), _) => format!("like the terminal “{}”", a.info.label),
            (None, Some(h)) => format!("on {}", label(h)),
            (None, None) => "on this computer".to_owned(),
        };
        let how = match (self.split, &self.anchor) {
            (Some(s), Some(_)) => format!("A new pane {} of it,", side_text(s)),
            _ => "A new tab,".to_owned(),
        };
        format!("{how} {at}")
    }

    /// The approval dialog's details.
    pub fn details(&self) -> String {
        let mut d = format!("{}, runs:\n\n{}", self.place(), reviewable(&self.command));
        if let Some(cwd) = &self.cwd {
            let _ = write!(d, "\n\nin {cwd}");
        }
        d.push_str(if self.keep_open {
            "\n\nThe terminal stays open afterwards."
        } else {
            "\n\nThe terminal closes when the command succeeds."
        });
        d
    }

    /// The line typed into the new shell: on another machine, it changes to `cwd` first (a
    /// local shell starts there).
    fn line(&self) -> Result<String, String> {
        let local = match (&self.anchor, &self.host) {
            (Some(a), _) => a.info.kind == "local",
            (None, Some(_)) => false,
            (None, None) => true,
        };
        match self.cwd.as_deref().filter(|_| !local) {
            None => Ok(self.command.clone()),
            // Single quotes work alike in bash, zsh, fish and PowerShell when the folder holds
            // no quote or backslash.
            Some(dir) if !dir.contains(['\'', '\\']) => {
                Ok(format!("cd '{dir}' && {}", self.command))
            }
            Some(_) => Err(
                "the folder to run in contains a quote or a backslash; change to it \
                            in the command instead"
                    .into(),
            ),
        }
    }
}

fn side_text(s: Split) -> &'static str {
    match s {
        Split::Right => "on the right",
        Split::Left => "on the left",
        Split::Up => "above",
        Split::Down => "below",
    }
}

/// Exit statuses as `tw` and agents see them: what the shell reported, as a number.
fn status(exit: Option<i32>) -> Value {
    exit.map_or(Value::Null, |e| json!(e))
}

impl AgentHandler {
    pub(super) fn plan_run(&self, a: Value, caller: &Caller) -> Result<RunPlan, String> {
        #[derive(Deserialize)]
        struct A {
            command: String,
            terminal: Option<String>,
            host: Option<String>,
            split: Option<String>,
            label: Option<String>,
            cwd: Option<String>,
            #[serde(default = "yes")]
            focus: bool,
            #[serde(default)]
            keep_open: bool,
            wait_seconds: Option<u64>,
            /// `tw run --wait` (milliseconds, up to a week; `tw` only).
            wait_ms: Option<u64>,
        }
        fn yes() -> bool {
            true
        }
        let a: A = args(a)?;
        let command = a.command.trim().to_owned();
        if command.is_empty() {
            return Err("command is empty".into());
        }
        if command.len() > control::MAX_COMMAND_BYTES {
            return Err(format!(
                "the command is longer than {} bytes",
                control::MAX_COMMAND_BYTES
            ));
        }
        if command.chars().any(|c| c.is_control() && c != '\t') {
            return Err("the command must be one line without control characters".into());
        }
        let label = a
            .label
            .map(|l| l.trim().to_owned())
            .filter(|l| !l.is_empty());
        if label.as_ref().is_some_and(|l| {
            l.chars().count() > control::MAX_LABEL_CHARS || l.chars().any(char::is_control)
        }) {
            return Err(format!(
                "label takes 1 to {} characters",
                control::MAX_LABEL_CHARS
            ));
        }
        let cwd = a.cwd.filter(|c| !c.trim().is_empty());
        if cwd
            .as_ref()
            .is_some_and(|c| c.len() > control::MAX_PATH_BYTES || c.chars().any(char::is_control))
        {
            return Err("cwd is not a folder".into());
        }
        let split = match a.split.as_deref() {
            None => None,
            Some(s) => Some(Split::parse(s).ok_or("split is right, left, up or down")?),
        };
        let anchor = a
            .terminal
            .as_deref()
            .map(|t| self.terminal(t))
            .transpose()?;
        if let Some(t) = &anchor
            && t.info.kind == "serial"
        {
            return Err("a serial console has no shell to run a command in".into());
        }
        let host = match (&anchor, a.host.as_deref().map(str::trim)) {
            (Some(_), _) => None,
            (None, None) => return Err("give a terminal to open it like, or a host".into()),
            (None, Some("local")) => {
                if !cfg!(desktop) {
                    return Err("this device has no local terminals".into());
                }
                // Local shells are not a saved host the user could pick.
                if !self.state.settings().all_hosts {
                    return Err(
                        "local terminals are not available to agents (only selected \
                                hosts are)"
                            .into(),
                    );
                }
                None
            }
            (None, Some(h)) => Some(self.host(h)?),
        };
        if split.is_some() && anchor.is_none() {
            return Err("split needs a terminal to split".into());
        }
        let wait = match a.wait_ms.filter(|_| caller.terminal.is_some()) {
            Some(ms) => Some(Duration::from_millis(ms).min(control::MAX_WAIT)),
            None => a
                .wait_seconds
                .filter(|s| *s > 0)
                .map(|s| Duration::from_secs(s.min(super::MAX_TIMEOUT_SECS))),
        };
        let plan = RunPlan {
            anchor,
            host,
            command,
            split,
            label,
            cwd,
            focus: a.focus,
            keep_open: a.keep_open,
            wait,
        };
        plan.line()?;
        Ok(plan)
    }

    /// Opens the terminal, types the command at its first prompt, and waits for it if asked.
    pub(super) async fn run_in_terminal(
        &self,
        plan: RunPlan,
        caller: &Caller,
    ) -> Result<Value, String> {
        let line = plan.line()?;
        let request_id = uuid::Uuid::now_v7().to_string();
        let opened = self.state.expect_terminal(&request_id, plan.label.clone());
        let request = RunTerminalRequest {
            request_id: request_id.clone(),
            anchor: plan.anchor.as_ref().map(|a| a.id.clone()),
            host_id: plan.host.as_ref().map(|h| h.id.to_string()),
            split: plan.split.map(|s| s.name().to_owned()),
            label: plan.label.clone(),
            // A local shell starts in the folder; elsewhere the line changes to it.
            cwd: plan.cwd.clone().filter(|_| line == plan.command),
            focus: plan.focus,
        };
        self.app
            .emit(RUN_TERMINAL_EVENT, request)
            .map_err(|e| e.to_string())?;
        let session = match tokio::time::timeout(OPEN_TIMEOUT, opened).await {
            Ok(Ok(Ok(id))) => id,
            Ok(Ok(Err(message))) => return Err(format!("the terminal did not open: {message}")),
            Ok(Err(_)) => return Err("the terminal did not open".into()),
            Err(_) => {
                self.state
                    .terminal_opened(&request_id, Err("timed out".into()));
                return Err("the terminal did not open in time".into());
            }
        };
        let manager = self.app.state::<SessionManager>();
        let (info, blocks) = manager
            .get(&session)
            .ok_or("the new terminal closed before its command could run")?;
        self.state.run_started(
            &session,
            RunState {
                opened_by: caller.connection,
                block: None,
            },
        );
        // The first prompt of the new shell, with shell integration.
        let deadline = tokio::time::Instant::now() + PROMPT_TIMEOUT;
        loop {
            {
                let b = blocks.lock();
                if b.has_integration() && !b.is_running() {
                    break;
                }
            }
            if manager.get(&session).is_none() {
                return Err("the new terminal closed before its command could run".into());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(format!(
                    "the new terminal {session} shows no prompt with shell integration, so the \
                     command was not run (turn on shell integration for this host)"
                ));
            }
            tokio::time::sleep(POLL).await;
        }
        let first = blocks.lock().next_id();
        type_at_prompt(&self.app, &session, &line, true)?;
        self.state.run_started(
            &session,
            RunState {
                opened_by: caller.connection,
                block: Some(first),
            },
        );
        if !plan.keep_open {
            close_when_done(self.app.clone(), session.clone(), blocks.clone(), first);
        }
        let mut result = json!({
            "terminal": session,
            "label": info.label,
        });
        if let Some(wait) = plan.wait {
            let done = self.wait_block(&session, &blocks, first, wait).await;
            if let Some(map) = result.as_object_mut()
                && let Some(done) = done.as_object()
            {
                map.extend(done.clone());
            }
        }
        Ok(result)
    }

    /// Waits until block `first` (or a later one) of `session` finished.
    async fn wait_block(
        &self,
        session: &str,
        blocks: &crate::sessions::Blocks,
        first: u64,
        timeout: Duration,
    ) -> Value {
        let redact = self.state.settings().redact_secrets;
        let manager = self.app.state::<SessionManager>();
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            {
                let b = blocks.lock();
                if let Some((id, exit)) = b.last_finished().filter(|(id, _)| *id >= first) {
                    let block = b.blocks().iter().rev().find(|x| x.id == id);
                    let (output, cut) = block.map_or((String::new(), false), |x| {
                        let (o, cut) = screen(&x.output, MAX_TERMINAL_OUTPUT, redact);
                        (o, cut || x.omitted_lines > 0)
                    });
                    return json!({
                        "finished": true,
                        "command": block.map(|x| command_text(&x.command, redact)),
                        "exit_status": status(exit),
                        "output": output,
                        "output_truncated": cut,
                    });
                }
            }
            if manager.get(session).is_none() {
                return json!({
                    "finished": false,
                    "closed": true,
                    "note": "The terminal closed before the command finished.",
                });
            }
            if tokio::time::Instant::now() >= deadline {
                return json!({ "finished": false, "timed_out": true });
            }
            tokio::time::sleep(POLL).await;
        }
    }

    /// Types `text` (a line break presses Enter), then presses `keys`.
    pub(super) fn send_keys(
        &self,
        terminal: &Terminal,
        text: Option<&str>,
        keys: &[String],
    ) -> Result<Value, String> {
        let asking = terminal
            .blocks
            .lock()
            .tail(1)
            .last()
            .is_some_and(|l| term_intel::is_password_prompt(l));
        if asking {
            return Err("The terminal asks for a password: nothing was typed.".into());
        }
        // Text run at a prompt Termwire edits (block rendering) goes through its editor.
        let at_prompt = {
            let b = terminal.blocks.lock();
            b.has_integration() && !b.is_running()
        };
        if let Some(t) = text.filter(|_| at_prompt && editor_mode(&self.app))
            && (keys.is_empty() || keys == ["enter"])
        {
            type_at_prompt(&self.app, &terminal.id, t, !keys.is_empty())?;
            return Ok(json!({ "sent": true, "bytes": t.len() + keys.len() }));
        }
        let mut data = text.map(control::typed).unwrap_or_default();
        for k in keys {
            data.extend(control::key_bytes(k).ok_or_else(|| format!("unknown key '{k}'"))?);
        }
        let n = data.len();
        self.app
            .state::<SessionManager>()
            .send(&terminal.id, Input::Data(data))
            .map_err(|e| super::cmd_err(&e))?;
        Ok(json!({ "sent": true, "bytes": n }))
    }

    /// Waits for the command running in `terminal` (or the one `run_in_terminal` is about to
    /// type there); without one, the last command's exit status.
    pub(super) async fn wait_for_command(&self, terminal: &Terminal, timeout: Duration) -> Value {
        let target = {
            let b = terminal.blocks.lock();
            b.running().map(|r| r.id)
        };
        let target = match target {
            Some(id) => Some(id),
            // A command `run_in_terminal` types: while the shell starts, wait for that.
            None => match self.state.run(&terminal.id) {
                Some(RunState {
                    block: Some(id), ..
                }) if terminal
                    .blocks
                    .lock()
                    .last_finished()
                    .is_none_or(|(last, _)| last < id) =>
                {
                    Some(id)
                }
                Some(RunState { block: None, .. }) => {
                    let deadline = tokio::time::Instant::now() + timeout.min(PROMPT_TIMEOUT);
                    loop {
                        tokio::time::sleep(POLL).await;
                        if let Some(RunState {
                            block: Some(id), ..
                        }) = self.state.run(&terminal.id)
                        {
                            break Some(id);
                        }
                        if tokio::time::Instant::now() >= deadline {
                            break None;
                        }
                    }
                }
                _ => None,
            },
        };
        let Some(first) = target else {
            let b = terminal.blocks.lock();
            if !b.has_integration() {
                return json!({
                    "finished": false,
                    "note": "This terminal has no shell integration, so Termwire cannot tell \
                             whether a command runs.",
                });
            }
            let last = b.last_finished();
            let redact = self.state.settings().redact_secrets;
            let command = last.and_then(|(id, _)| {
                b.blocks()
                    .iter()
                    .rev()
                    .find(|x| x.id == id)
                    .map(|x| command_text(&x.command, redact))
            });
            return json!({
                "finished": true,
                "idle": true,
                "command": command,
                "exit_status": status(last.and_then(|(_, e)| e)),
            });
        };
        self.wait_block(&terminal.id, &terminal.blocks, first, timeout)
            .await
    }

    /// Closes the tab or pane of `terminal`, and its session.
    pub(super) async fn close_terminal(&self, terminal: &Terminal) -> Result<Value, String> {
        let manager = self.app.state::<SessionManager>();
        self.app
            .emit(CLOSE_TERMINAL_EVENT, terminal.id.clone())
            .map_err(|e| e.to_string())?;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while manager.get(&terminal.id).is_some() {
            if tokio::time::Instant::now() >= deadline {
                // No tab took it (or it hangs): end the session itself.
                let _ = manager.send(&terminal.id, Input::Close);
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(json!({ "closed": true, "terminal": terminal.id }))
    }
}

/// Closes terminal `session` once block `first` (the command it was opened for) succeeded.
fn close_when_done(
    app: tauri::AppHandle,
    session: String,
    blocks: crate::sessions::Blocks,
    first: u64,
) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let done = blocks.lock().last_finished().filter(|(id, _)| *id >= first);
            if let Some((_, exit)) = done {
                // A failed command stays on screen, for the user to see why.
                if exit == Some(0) {
                    let _ = app.emit(CLOSE_TERMINAL_EVENT, session);
                }
                break;
            }
            if app.state::<SessionManager>().get(&session).is_none() {
                break;
            }
        }
    });
}

/// Whether Termwire edits the command line at prompts itself (commands show as blocks): the
/// shell integration then reports Enter to the app instead of running the line.
fn editor_mode(app: &tauri::AppHandle) -> bool {
    let prefs: crate::prefs::TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    prefs.shell_integration && prefs.block_rendering
}

/// Types `text` at the prompt of terminal `session`, and runs it with `run`: through the UI as
/// if typed there where Termwire edits the command line, else straight to the shell.
fn type_at_prompt(
    app: &tauri::AppHandle,
    session: &str,
    text: &str,
    run: bool,
) -> Result<(), String> {
    if editor_mode(app) {
        return app
            .emit(
                TYPE_AT_PROMPT_EVENT,
                TypeAtPrompt {
                    session_id: session.to_owned(),
                    text: text.to_owned(),
                    run,
                },
            )
            .map_err(|e| e.to_string());
    }
    let mut data = control::typed(text);
    if run {
        data.push(b'\r');
    }
    app.state::<SessionManager>()
        .send(session, Input::Data(data))
        .map_err(|e| super::cmd_err(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(cwd: Option<&str>, local: bool) -> RunPlan {
        RunPlan {
            anchor: None,
            host: (!local).then(|| {
                serde_json::from_value(json!({
                    "id": core_model::HostId::new(), "label": "web", "address": "web",
                }))
                .unwrap_or_else(|e| panic!("{e}"))
            }),
            command: "make test".into(),
            split: None,
            label: None,
            cwd: cwd.map(str::to_owned),
            focus: true,
            keep_open: false,
            wait: None,
        }
    }

    #[test]
    fn a_remote_command_changes_to_its_folder_first() {
        assert_eq!(plan(None, false).line().ok().as_deref(), Some("make test"));
        assert_eq!(
            plan(Some("/srv/my app"), false).line().ok().as_deref(),
            Some("cd '/srv/my app' && make test")
        );
        // A local shell starts there instead.
        assert_eq!(
            plan(Some("/srv"), true).line().ok().as_deref(),
            Some("make test")
        );
        assert!(plan(Some("/srv/it's"), false).line().is_err());
        let d = plan(Some("/srv"), false).details();
        assert!(
            d.starts_with("A new tab, on web, runs:\n\nmake test"),
            "{d}"
        );
        assert!(
            d.ends_with("The terminal closes when the command succeeds."),
            "{d}"
        );
    }
}
