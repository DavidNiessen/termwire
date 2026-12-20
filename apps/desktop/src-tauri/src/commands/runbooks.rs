// SPDX-License-Identifier: GPL-3.0-or-later
//! Runs [`Runbook`]s: every step on every target host, in lockstep.
//!
//! A run connects to all hosts in parallel, then runs one step at a time on every host that is
//! still in the run, without a terminal (like `ssh host 'script'`). A step marked `confirm`
//! waits for one decision in the UI before it starts anywhere. A host leaves the run when a
//! step fails there (non-zero exit status, missing expected text, timeout), unless the step
//! continues on errors; its remaining steps are skipped. Progress is sent as `runbook://run`
//! events carrying the whole [`RunbookRun`], and the finished run is kept in the vault on this
//! device only.

use crate::commands::{blocking, ordered};
use crate::error::{CmdError, CmdResult};
use crate::net::{self, Asker};
use crate::sessions::resolve::{self, Plan};
use crate::state::AppState;
use core_model::{
    Host, HostId, HostRunResult, RunStatus, Runbook, RunbookId, RunbookRun, RunbookRunId,
    RunbookStep, StepResult, StepStatus, tail_output,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinSet;

/// Event carrying a [`RunbookRun`] whenever it changes.
pub const RUN_EVENT: &str = "runbook://run";

/// Output read from one step on one host before it counts as failed.
const MAX_EXEC_OUTPUT: usize = 8 * 1024 * 1024;
/// Hosts one run may target.
const MAX_HOSTS: usize = 500;

/// A value for one `{{variable}}` of a runbook.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunbookValue {
    pub name: String,
    pub value: String,
}

/// Payload of a `runbook://run` event.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunbookRunEvent {
    pub run: RunbookRun,
}

struct Active {
    run: RunbookRun,
    decision: Option<oneshot::Sender<bool>>,
    cancel: watch::Sender<bool>,
}

/// Runs in progress.
#[derive(Default)]
pub struct RunbookManager {
    active: Mutex<HashMap<RunbookRunId, Active>>,
}

impl RunbookManager {
    fn snapshot(&self) -> Vec<RunbookRun> {
        self.active.lock().values().map(|a| a.run.clone()).collect()
    }

    /// Stops every run (on vault lock).
    pub fn cancel_all(&self) {
        for a in self.active.lock().values_mut() {
            let _ = a.cancel.send(true);
            if let Some(d) = a.decision.take() {
                let _ = d.send(false);
            }
        }
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn parse_id<T: std::str::FromStr>(s: &str, what: &str) -> CmdResult<T> {
    s.parse()
        .map_err(|_| CmdError::invalid(format!("invalid {what} id")))
}

/// Lists finished runs kept on this device and the runs in progress, newest first.
#[tauri::command]
#[specta::specta]
pub fn list_runbook_runs(
    state: State<'_, AppState>,
    runs: State<'_, RunbookManager>,
    runbook_id: Option<String>,
) -> CmdResult<Vec<RunbookRun>> {
    let filter: Option<RunbookId> = runbook_id
        .as_deref()
        .map(|id| parse_id(id, "runbook"))
        .transpose()?;
    let active = runs.snapshot();
    let mut out: Vec<RunbookRun> = ordered::with_vault(&state, |v| Ok(v.list::<RunbookRun>()?))?;
    out.retain(|r| !active.iter().any(|a| a.id == r.id));
    out.extend(active);
    if let Some(f) = filter {
        out.retain(|r| r.runbook == f);
    }
    out.sort_by_key(|r| std::cmp::Reverse(r.started_at));
    Ok(out)
}

/// Deletes a finished run's log.
#[tauri::command]
#[specta::specta]
pub fn delete_runbook_run(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<bool> {
    let deleted = ordered::with_vault(&state, |v| Ok(v.delete::<RunbookRun>(&id)?))?;
    if deleted {
        notify(&app, "runbookRun");
    }
    Ok(deleted)
}

/// Deletes a runbook and the run logs kept for it.
#[tauri::command]
#[specta::specta]
pub fn delete_runbook(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<bool> {
    let rb: RunbookId = parse_id(&id, "runbook")?;
    let deleted = ordered::with_vault(&state, |v| {
        for run in v.list::<RunbookRun>()? {
            if run.runbook == rb {
                v.delete::<RunbookRun>(&run.id.to_string())?;
            }
        }
        Ok(v.delete::<Runbook>(&id)?)
    })?;
    notify(&app, "runbookRun");
    if deleted {
        notify(&app, "runbook");
    }
    Ok(deleted)
}

/// Starts a runbook on the given hosts. Every variable without a default needs a value.
#[tauri::command]
#[specta::specta]
pub async fn runbook_start(
    app: AppHandle,
    runbook_id: String,
    host_ids: Vec<String>,
    values: Vec<RunbookValue>,
) -> CmdResult<RunbookRun> {
    let rb_id: RunbookId = parse_id(&runbook_id, "runbook")?;
    let mut ids: Vec<HostId> = Vec::new();
    for id in &host_ids {
        let id = parse_id(id, "host")?;
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if ids.is_empty() {
        return Err(CmdError::invalid("choose at least one host"));
    }
    if ids.len() > MAX_HOSTS {
        return Err(CmdError::invalid(format!(
            "a run can target at most {MAX_HOSTS} hosts"
        )));
    }
    let (runbook, hosts) = blocking(app.clone(), move |state| {
        state.with_vault(|v| {
            let runbook = v
                .list::<Runbook>()?
                .into_iter()
                .find(|r| r.id == rb_id)
                .ok_or_else(|| CmdError::not_found("runbook not found"))?;
            let all = v.list::<Host>()?;
            let hosts = ids
                .iter()
                .map(|id| {
                    all.iter()
                        .find(|h| h.id == *id)
                        .cloned()
                        .ok_or_else(|| CmdError::not_found("host not found"))
                })
                .collect::<CmdResult<Vec<_>>>()?;
            Ok((runbook, hosts))
        })
    })
    .await?;
    let values: Vec<(String, String)> = values.into_iter().map(|v| (v.name, v.value)).collect();
    if let Some(missing) = runbook
        .variables()
        .into_iter()
        .find(|v| v.default.is_none() && !values.iter().any(|(k, _)| *k == v.name))
    {
        return Err(CmdError::invalid(format!(
            "enter a value for {{{{{}}}}}",
            missing.name
        )));
    }
    let run = RunbookRun {
        id: RunbookRunId::new(),
        runbook: runbook.id,
        label: runbook.label.clone(),
        step_labels: runbook.steps.iter().map(|s| s.label.clone()).collect(),
        status: RunStatus::Running,
        waiting_step: None,
        hosts: hosts
            .iter()
            .map(|h| HostRunResult {
                host: h.id,
                label: h.label.clone(),
                steps: runbook
                    .steps
                    .iter()
                    .map(|_| StepResult::pending())
                    .collect(),
            })
            .collect(),
        started_at: now_ms(),
        finished_at: None,
    };
    let (cancel, cancel_rx) = watch::channel(false);
    app.state::<RunbookManager>().active.lock().insert(
        run.id,
        Active {
            run: run.clone(),
            decision: None,
            cancel,
        },
    );
    emit(&app, &run);
    let (app2, run_id) = (app.clone(), run.id);
    tauri::async_runtime::spawn(async move {
        execute(&app2, run_id, &runbook, &hosts, &values, cancel_rx).await;
    });
    Ok(run)
}

/// Answers the confirmation a run is waiting for.
#[tauri::command]
#[specta::specta]
pub fn runbook_respond(
    runs: State<'_, RunbookManager>,
    run_id: String,
    proceed: bool,
) -> CmdResult<()> {
    let id: RunbookRunId = parse_id(&run_id, "run")?;
    let decision = runs
        .active
        .lock()
        .get_mut(&id)
        .and_then(|a| a.decision.take())
        .ok_or_else(|| CmdError::not_found("this run is not waiting"))?;
    let _ = decision.send(proceed);
    Ok(())
}

/// Stops a run. Steps that are running are abandoned; the rest are skipped.
#[tauri::command]
#[specta::specta]
pub fn runbook_cancel(runs: State<'_, RunbookManager>, run_id: String) -> CmdResult<()> {
    let id: RunbookRunId = parse_id(&run_id, "run")?;
    let mut active = runs.active.lock();
    let a = active
        .get_mut(&id)
        .ok_or_else(|| CmdError::not_found("this run has ended"))?;
    let _ = a.cancel.send(true);
    if let Some(d) = a.decision.take() {
        let _ = d.send(false);
    }
    Ok(())
}

fn notify(app: &AppHandle, kind: &str) {
    let _ = app.emit(
        super::entities::VAULT_CHANGED,
        super::entities::VaultChanged {
            kind: kind.to_owned(),
        },
    );
}

fn emit(app: &AppHandle, run: &RunbookRun) {
    let _ = app.emit(RUN_EVENT, RunbookRunEvent { run: run.clone() });
}

/// Applies `f` to the active run and sends the new state.
fn update(app: &AppHandle, id: RunbookRunId, f: impl FnOnce(&mut RunbookRun)) {
    let manager = app.state::<RunbookManager>();
    let snapshot = {
        let mut active = manager.active.lock();
        let Some(a) = active.get_mut(&id) else { return };
        f(&mut a.run);
        a.run.clone()
    };
    emit(app, &snapshot);
}

/// Marks every pending step of host `h` from `from` on as skipped.
fn skip_rest(run: &mut RunbookRun, h: usize, from: usize, note: &str) {
    if let Some(host) = run.hosts.get_mut(h) {
        for step in host.steps.iter_mut().skip(from) {
            if matches!(step.status, StepStatus::Pending | StepStatus::Running) {
                step.status = StepStatus::Skipped;
                step.note = Some(note.to_owned());
                step.finished_at = Some(now_ms());
            }
        }
    }
}

async fn connect(app: &AppHandle, host: &Host) -> Result<ssh_engine::Connection, String> {
    let plan = match resolve::plan_for_host(app, &host.id.to_string()).map_err(|e| e.message)? {
        Plan::Ssh(p) => p,
        Plan::Telnet(_) => return Err("this host only supports Telnet".into()),
    };
    net::connect(app, &plan, Asker::Global(app.clone()))
        .await
        .map_err(|e| e.message)
}

/// Waits until `cancel` turns true (or its sender is gone).
async fn cancelled(cancel: &mut watch::Receiver<bool>) {
    let _ = cancel.wait_for(|c| *c).await;
}

#[allow(
    clippy::too_many_lines,
    reason = "one linear pass over the steps reads best in one place"
)]
async fn execute(
    app: &AppHandle,
    id: RunbookRunId,
    runbook: &Runbook,
    hosts: &[Host],
    values: &[(String, String)],
    mut cancel: watch::Receiver<bool>,
) {
    // Connect to every host at once.
    let mut conns: Vec<Option<ssh_engine::Connection>> = vec![None; hosts.len()];
    let mut set = JoinSet::new();
    // Which host each task is for, to tell which one a task that failed (panicked) was for.
    let mut tasks = HashMap::new();
    for (i, host) in hosts.iter().enumerate() {
        let (app, host) = (app.clone(), host.clone());
        let task = set.spawn(async move { (i, connect(&app, &host).await) });
        tasks.insert(task.id(), i);
    }
    let mut stopped = false;
    loop {
        tokio::select! {
            joined = set.join_next_with_id() => match joined {
                Some(Ok((_, (i, Ok(conn))))) => conns[i] = Some(conn),
                Some(Ok((_, (i, Err(e))))) => update(app, id, |r| {
                    skip_rest(r, i, 0, &format!("could not connect: {e}"));
                }),
                Some(Err(e)) => {
                    if let Some(&i) = tasks.get(&e.id()) {
                        update(app, id, |r| skip_rest(r, i, 0, "could not connect"));
                    }
                }
                None => break,
            },
            () = cancelled(&mut cancel) => {
                set.abort_all();
                stopped = true;
                break;
            }
        }
    }

    for (si, step) in runbook.steps.iter().enumerate() {
        if stopped {
            break;
        }
        if conns.iter().all(Option::is_none) {
            break;
        }
        if step.confirm {
            let (tx, rx) = oneshot::channel();
            {
                let manager = app.state::<RunbookManager>();
                if let Some(a) = manager.active.lock().get_mut(&id) {
                    a.decision = Some(tx);
                }
            }
            update(app, id, |r| {
                r.status = RunStatus::Waiting;
                r.waiting_step = u32::try_from(si).ok();
            });
            let proceed = tokio::select! {
                d = rx => d.unwrap_or(false),
                () = cancelled(&mut cancel) => false,
            };
            update(app, id, |r| {
                r.status = RunStatus::Running;
                r.waiting_step = None;
            });
            if !proceed {
                stopped = true;
                break;
            }
        }
        let Some(script) = runbook.render_step(si, values) else {
            break;
        };
        let started = now_ms();
        update(app, id, |r| {
            for (h, conn) in conns.iter().enumerate() {
                if conn.is_some()
                    && let Some(s) = r.hosts.get_mut(h).and_then(|x| x.steps.get_mut(si))
                {
                    s.status = StepStatus::Running;
                    s.started_at = Some(started);
                }
            }
        });
        let timeout = Duration::from_secs(u64::from(
            step.timeout_secs
                .unwrap_or(RunbookStep::DEFAULT_TIMEOUT_SECS),
        ));
        let mut set = JoinSet::new();
        let mut tasks = HashMap::new();
        for (h, conn) in conns.iter().enumerate() {
            let Some(conn) = conn.clone() else { continue };
            let script = script.clone();
            let task = set.spawn(async move {
                let opts = ssh_engine::ExecOptions {
                    max_output: MAX_EXEC_OUTPUT,
                    stdin: None,
                    timeout: Some(timeout),
                    env: Vec::new(),
                };
                (h, conn.exec_with(&script, opts).await)
            });
            tasks.insert(task.id(), h);
        }
        loop {
            tokio::select! {
                joined = set.join_next_with_id() => {
                    let (h, (status, exit, output, note), panicked) = match joined {
                        None => break,
                        Some(Ok((_, (h, result)))) => (h, finish_step(step, result), false),
                        // The task failed (panicked): the step failed, and the host's
                        // connection is not used for the steps after it.
                        Some(Err(e)) => {
                            let Some(&h) = tasks.get(&e.id()) else { continue };
                            let note = Some("the step stopped unexpectedly".to_owned());
                            (h, (StepStatus::Failed, None, String::new(), note), true)
                        }
                    };
                    let failed = status == StepStatus::Failed;
                    let drop_host = panicked || failed && !step.continue_on_error;
                    if drop_host && let Some(conn) = conns[h].take() {
                        conn.close().await;
                    }
                    update(app, id, |r| {
                        if let Some(s) = r.hosts.get_mut(h).and_then(|x| x.steps.get_mut(si)) {
                            s.status = status;
                            s.exit_status = exit;
                            s.output = output;
                            s.note = note;
                            s.finished_at = Some(now_ms());
                        }
                        if drop_host {
                            skip_rest(r, h, si + 1, "an earlier step failed");
                        }
                    });
                }
                () = cancelled(&mut cancel) => {
                    set.abort_all();
                    stopped = true;
                    break;
                }
            }
        }
    }

    for conn in conns.into_iter().flatten() {
        conn.close().await;
    }
    let finished = {
        let manager = app.state::<RunbookManager>();
        let mut active = manager.active.lock();
        let Some(mut a) = active.remove(&id) else {
            return;
        };
        let note = if stopped { "stopped" } else { "not run" };
        for h in 0..a.run.hosts.len() {
            skip_rest(&mut a.run, h, 0, note);
        }
        let any_failed = a
            .run
            .hosts
            .iter()
            .flat_map(|h| &h.steps)
            .any(|s| s.status == StepStatus::Failed);
        a.run.status = if stopped {
            RunStatus::Cancelled
        } else if any_failed {
            RunStatus::Failed
        } else {
            RunStatus::Succeeded
        };
        a.run.waiting_step = None;
        a.run.finished_at = Some(now_ms());
        a.run
    };
    emit(app, &finished);
    if let Err(e) = save(app, &finished, hosts) {
        tracing::warn!(error = %e.message, "could not keep the runbook run");
    }
}

/// Status, exit code, output and note of a finished step.
fn finish_step(
    step: &RunbookStep,
    result: Result<ssh_engine::ExecOutput, ssh_engine::SshError>,
) -> (StepStatus, Option<u32>, String, Option<String>) {
    match result {
        Ok(out) => {
            let mut text = clean_output(&out.stdout);
            let stderr = clean_output(&out.stderr);
            if !stderr.is_empty() {
                if !text.is_empty() && !text.ends_with('\n') {
                    text.push('\n');
                }
                text.push_str(&stderr);
            }
            let ok = step.succeeded(out.exit_status, &text);
            let note = match (&out.exit_signal, ok, &step.expect) {
                (Some(sig), _, _) => Some(format!("killed by signal {sig}")),
                (None, false, Some(e)) if out.exit_status == Some(0) && !e.is_empty() => {
                    Some(format!("the output does not contain {e:?}"))
                }
                _ => None,
            };
            let status = if ok {
                StepStatus::Succeeded
            } else {
                StepStatus::Failed
            };
            (
                status,
                out.exit_status,
                tail_output(&text, RunbookRun::MAX_STEP_OUTPUT),
                note,
            )
        }
        Err(e) => (StepStatus::Failed, None, String::new(), Some(e.to_string())),
    }
}

/// Keeps the run log, counts the run, remembers the hosts and drops the oldest logs.
fn save(app: &AppHandle, run: &RunbookRun, hosts: &[Host]) -> CmdResult<()> {
    let state = app.state::<AppState>();
    state.with_vault(|v| {
        v.put(run)?;
        if let Some(mut rb) = v
            .list::<Runbook>()?
            .into_iter()
            .find(|r| r.id == run.runbook)
        {
            rb.run_count = rb.run_count.saturating_add(1);
            rb.targets = hosts.iter().map(|h| h.id).collect();
            rb.updated_at = now_ms();
            v.put(&rb)?;
        }
        let mut kept: Vec<RunbookRun> = v
            .list::<RunbookRun>()?
            .into_iter()
            .filter(|r| r.runbook == run.runbook)
            .collect();
        kept.sort_by_key(|r| std::cmp::Reverse(r.started_at));
        for old in kept.iter().skip(RunbookRun::KEEP_PER_RUNBOOK) {
            v.delete::<RunbookRun>(&old.id.to_string())?;
        }
        Ok(())
    })?;
    notify(app, "runbookRun");
    notify(app, "runbook");
    Ok(())
}

/// Command output as plain text: escape sequences, control characters (except line breaks and
/// tabs) and invisible or reordering characters are removed, `\r\n` becomes `\n`.
fn clean_output(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                // CSI: parameters and intermediates up to a final byte.
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC, DCS, APC, PM, SOS: up to BEL or ST.
                Some(']' | 'P' | '_' | '^' | 'X') => {
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' {
                            break;
                        }
                        if c == '\u{1b}' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    out.push('\n');
                }
            }
            '\n' | '\t' => out.push(c),
            c if c.is_control() => {}
            '\u{00AD}'
            | '\u{061C}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{E0000}'..='\u{E007F}' => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_is_cleaned_of_escapes_and_hidden_text() {
        assert_eq!(
            clean_output(b"\x1b[1;31merror\x1b[0m: x\r\nnext\rover\x07"),
            "error: x\nnext\nover"
        );
        assert_eq!(
            clean_output(b"\x1b]0;title\x07a\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\"),
            "alink"
        );
        assert_eq!(clean_output("ab\u{202E}cd\u{200B}e".as_bytes()), "abcde");
        assert_eq!(clean_output(b"\xff ok\t1"), "\u{FFFD} ok\t1");
    }

    fn step(expect: Option<&str>) -> RunbookStep {
        RunbookStep {
            label: "s".into(),
            script: "true".into(),
            confirm: false,
            continue_on_error: false,
            expect: expect.map(str::to_owned),
            timeout_secs: None,
        }
    }

    #[test]
    fn steps_are_judged_by_exit_status_and_expected_text() {
        let out = |stdout: &[u8], stderr: &[u8], status: Option<u32>| {
            Ok(ssh_engine::ExecOutput {
                stdout: stdout.to_vec(),
                stderr: stderr.to_vec(),
                exit_status: status,
                exit_signal: None,
            })
        };
        let (s, exit, text, note) = finish_step(&step(None), out(b"a", b"b\n", Some(0)));
        assert_eq!(
            (s, exit, text.as_str(), note),
            (StepStatus::Succeeded, Some(0), "a\nb\n", None)
        );
        let (s, ..) = finish_step(&step(None), out(b"", b"", Some(2)));
        assert_eq!(s, StepStatus::Failed);
        let (s, _, _, note) = finish_step(&step(Some("healthy")), out(b"down", b"", Some(0)));
        assert_eq!(s, StepStatus::Failed);
        assert!(note.is_some_and(|n| n.contains("healthy")));
        let (s, ..) = finish_step(&step(Some("healthy")), out(b"", b"healthy", Some(0)));
        assert_eq!(s, StepStatus::Succeeded);
        let (s, _, _, note) = finish_step(
            &step(None),
            Err(ssh_engine::SshError::Timeout(Duration::from_secs(1))),
        );
        assert_eq!(s, StepStatus::Failed);
        assert!(note.is_some());
    }
}
