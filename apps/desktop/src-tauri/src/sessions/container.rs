// SPDX-License-Identifier: GPL-3.0-or-later
//! Shells in and logs of Docker and Podman containers and Kubernetes pods: the runtime's own
//! tool (`docker exec -it`, `kubectl exec -it`, `… logs -f`) in a terminal, on this device or
//! on a saved host over SSH. A pod that is gone is replaced by a running pod of its workload
//! first, so a restored tab survives a rollout.

use super::record::Recorder;
use super::types::ContainerAction;
use super::{EventSink, Input, SessionEvent, SessionPhase};
use crate::commands::containers::{ContainerPlace, map_container};
use crate::error::{CmdError, CmdResult};
use crate::net::{self, Asker};
use crate::prefs::TerminalPrefs;
use container_engine::ContainerRef;
use container_engine::cli::{self, ShellOptions};
use container_engine::exec::{Exec, InContainer, SshExec};
use std::sync::Arc;
use tauri::Manager;
use tokio::sync::mpsc;

/// Lines of a container's log shown before it is followed.
const LOG_TAIL: u32 = 500;

/// Starts a terminal for `action` in `container` of `place`.
#[allow(clippy::too_many_arguments)]
pub fn spawn(
    app: &tauri::AppHandle,
    id: String,
    place: ContainerPlace,
    container: ContainerRef,
    action: ContainerAction,
    size: (u16, u16),
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    container
        .validate()
        .map_err(|e| CmdError::invalid(e.to_string()))?;
    if let ContainerAction::Shell { shell: Some(s) } = &action {
        cli::check_shell(s.trim()).map_err(|e| CmdError::invalid(e.0))?;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let started = Start {
            app: &app,
            id: &id,
            container,
            action,
            size,
        };
        match place {
            ContainerPlace::Host { host_id } => {
                on_host(started, &host_id, input, &sink).await;
                super::finish(&app, &id);
            }
            ContainerPlace::Local => {
                // Once started, the terminal finishes the session itself when it ends.
                if !here(started, input, &sink).await {
                    super::finish(&app, &id);
                }
            }
        }
    });
    Ok(())
}

/// What to start, and where it shows.
struct Start<'a> {
    app: &'a tauri::AppHandle,
    id: &'a str,
    container: ContainerRef,
    action: ContainerAction,
    size: (u16, u16),
}

impl Start<'_> {
    /// The command line to run for the container `found`.
    fn argv(&self, found: &ContainerRef, term: &str, nonce: &str) -> Vec<String> {
        match &self.action {
            ContainerAction::Shell { shell } => {
                let prefs: TerminalPrefs = crate::prefs::load(self.app, crate::prefs::TERMINAL);
                let opts = ShellOptions {
                    env: shell_env(&prefs, term, nonce),
                    shell: shell.clone(),
                };
                cli::shell_argv(found, &opts)
            }
            ContainerAction::Logs => cli::logs_argv(found, LOG_TAIL),
        }
    }

    /// Once the terminal shows: the shell gets integration (asked first: the container's
    /// shell is not the host's), its files the explorer, editor and completion.
    fn started(&self, sink: &EventSink, place: Arc<dyn Exec>, found: ContainerRef) {
        if !matches!(self.action, ContainerAction::Shell { .. }) {
            return;
        }
        sink.event(SessionEvent::ShellIntegration {
            mode: core_model::ShellIntegrationMode::Ask,
        });
        let (app, id) = (self.app.clone(), self.id.to_owned());
        let wanted = self.container.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(exec) = InContainer::new(place, wanted) else {
                return;
            };
            exec.set_found(found).await;
            let exec: Arc<dyn Exec> = Arc::new(exec);
            let fs = Arc::new(container_engine::files::ExecFs::new(exec.clone()));
            let completions = app.state::<crate::commands::complete::CompletionState>();
            completions.attach(&id, fs, exec);
            // The session may have ended (and been detached) meanwhile: undo a late attach.
            if app.state::<super::SessionManager>().get(&id).is_none() {
                completions.detach(&id);
            }
        });
    }
}

/// The variables the container's shell gets: the terminal's, and the switches of shell
/// integration (its value is the session's nonce).
fn shell_env(prefs: &TerminalPrefs, term: &str, nonce: &str) -> Vec<(String, String)> {
    let mut env = vec![
        ("TERM".to_owned(), term.to_owned()),
        ("COLORTERM".to_owned(), "truecolor".to_owned()),
        ("TERM_PROGRAM".to_owned(), "termwire".to_owned()),
    ];
    if prefs.shell_integration {
        let value = if nonce.is_empty() { "1" } else { nonce };
        env.push((term_intel::scripts::ENABLE_VAR.to_owned(), value.to_owned()));
        if prefs.prompt == crate::prefs::PromptStyle::Termwire {
            env.push((term_intel::scripts::PROMPT_VAR.to_owned(), "1".to_owned()));
        }
        if prefs.block_rendering {
            env.push((term_intel::scripts::EDITOR_VAR.to_owned(), "1".to_owned()));
        }
    }
    env
}

/// A label for the session log: the container, and the host it runs on.
fn log_label(found: &ContainerRef, host: Option<&str>) -> String {
    match host {
        Some(h) => format!("{} · {h}", found.label),
        None => found.label.clone(),
    }
}

/// The container on a saved host: its own SSH connection (prompts show in the tab, as for a
/// shell on the host), the runtime's tool in a terminal on it.
async fn on_host(
    s: Start<'_>,
    host_id: &str,
    input: mpsc::UnboundedReceiver<Input>,
    sink: &EventSink,
) {
    sink.status(SessionPhase::Connecting);
    let plan = match super::resolve::plan_for_host(s.app, host_id) {
        Ok(super::resolve::Plan::Ssh(plan)) => *plan,
        Ok(super::resolve::Plan::Telnet(_)) => {
            sink.closed(
                Some("Containers on a host are reached over SSH; this host uses Telnet.".into()),
                true,
            );
            return;
        }
        Err(e) => {
            sink.closed(Some(e.message), true);
            return;
        }
    };
    let conn = match net::connect(s.app, &plan, Asker::Session(sink.clone())).await {
        Ok(c) => c,
        Err(e) => {
            sink.closed(Some(e.message), true);
            return;
        }
    };
    let place: Arc<dyn Exec> = Arc::new(SshExec::new(conn.clone()));
    let found = match container_engine::locate(&*place, &s.container).await {
        Ok(r) => r,
        Err(e) => {
            sink.closed(Some(map_container(e).message), true);
            conn.close().await;
            return;
        }
    };
    let (cols, rows) = s.size;
    let request = ssh_engine::ShellRequest {
        term: plan.term_type.clone(),
        cols: u32::from(cols),
        rows: u32::from(rows),
        env: Vec::new(),
        agent_forwarding: false,
        command: Some(cli_line(&s.argv(&found, &plan.term_type, sink.nonce()))),
        x11: None,
    };
    let (handle, events) = match conn.open_shell(request).await {
        Ok(opened) => opened,
        Err(e) => {
            sink.closed(Some(e.to_string()), true);
            conn.close().await;
            return;
        }
    };
    sink.status(SessionPhase::Connected);
    let rec = Recorder::start(
        s.app,
        session_log::SessionKind::Container,
        plan.host_id,
        &log_label(&found, Some(&plan.label)),
        cols,
        rows,
        sink.nonce(),
    );
    s.started(sink, place, found);
    // Detected ports are forwarded through the host's connection (its `/proc/net` is the
    // host's, not the container's: not read).
    s.app
        .state::<crate::commands::ports::PortsState>()
        .attach(s.id, &conn, false);
    let shell = super::ssh::Shell {
        handle,
        events,
        early: Vec::new(),
        startup: None,
    };
    super::ssh::pump(s.app, s.id, &conn, shell, input, sink, &rec).await;
}

/// The command line for the server's shell: every word quoted.
fn cli_line(argv: &[String]) -> String {
    container_engine::exec::quote::sh_words(argv)
}

/// The container on this device: the runtime's tool in a local pseudo terminal, with the
/// login shell's environment (`DOCKER_HOST`, `KUBECONFIG`, the `PATH` its plugins are on).
/// Returns whether the terminal started (and finishes the session itself).
#[cfg(desktop)]
async fn here(s: Start<'_>, input: mpsc::UnboundedReceiver<Input>, sink: &EventSink) -> bool {
    sink.status(SessionPhase::Connecting);
    let local = match crate::commands::containers::local_place().await {
        Ok(l) => l,
        Err(e) => {
            sink.closed(Some(e.message), true);
            return false;
        }
    };
    let found = match container_engine::locate(&local, &s.container).await {
        Ok(r) => r,
        Err(e) => {
            sink.closed(Some(map_container(e).message), true);
            return false;
        }
    };
    let argv = s.argv(&found, "xterm-256color", sink.nonce());
    let Some((program, args)) = argv.split_first() else {
        return false;
    };
    let Some(path) = local.resolve(program) else {
        sink.closed(Some(format!("{program} is not installed")), true);
        return false;
    };
    let shell = super::local::ShellCmd {
        program: path.to_string_lossy().into_owned(),
        args: args.to_vec(),
        env: local.vars(),
        cwd: None,
    };
    let (cols, rows) = s.size;
    let label = log_label(&found, None);
    if let Err(e) = super::local::spawn_pty(
        s.app,
        s.id.to_owned(),
        shell,
        Vec::new(),
        (session_log::SessionKind::Container, &label),
        cols,
        rows,
        input,
        sink.clone(),
    ) {
        sink.closed(Some(e.message), true);
        return false;
    }
    s.started(sink, Arc::new(local), found);
    true
}

#[cfg(mobile)]
async fn here(_: Start<'_>, _: mpsc::UnboundedReceiver<Input>, sink: &EventSink) -> bool {
    sink.closed(
        Some("Containers on this device are not available on this platform.".into()),
        true,
    );
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prefs(integration: bool) -> TerminalPrefs {
        TerminalPrefs {
            shell_integration: integration,
            ..TerminalPrefs::default()
        }
    }

    #[test]
    fn the_shell_gets_the_terminal_and_integration() {
        // Random per run (not a hard-coded value).
        let nonce = uuid::Uuid::now_v7().simple().to_string();
        let env = shell_env(&prefs(true), "xterm-256color", &nonce);
        assert!(env.contains(&("TERM".into(), "xterm-256color".into())));
        assert!(env.contains(&(term_intel::scripts::ENABLE_VAR.into(), nonce.clone())));
        let off = shell_env(&prefs(false), "xterm", &nonce);
        assert!(
            !off.iter()
                .any(|(k, _)| k == term_intel::scripts::ENABLE_VAR)
        );
        // Without a nonce the switch is still on, as for SSH sessions.
        let no_nonce = String::new();
        assert!(
            shell_env(&prefs(true), "xterm", &no_nonce)
                .contains(&(term_intel::scripts::ENABLE_VAR.into(), "1".into()))
        );
    }

    #[test]
    fn logs_name_the_container_and_its_host() {
        let r = ContainerRef {
            runtime: container_engine::Runtime::Docker,
            target: "web".into(),
            label: "web".into(),
            sudo: false,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        };
        assert_eq!(log_label(&r, Some("prod")), "web · prod");
        assert_eq!(log_label(&r, None), "web");
    }

    #[test]
    fn command_lines_quote_every_word() {
        let line = cli_line(&["docker".into(), "exec".into(), "it's".into()]);
        assert_eq!(line, r"'docker' 'exec' 'it'\''s'");
    }
}
