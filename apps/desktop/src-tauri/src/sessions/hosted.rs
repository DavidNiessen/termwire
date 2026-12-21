// SPDX-License-Identifier: GPL-3.0-or-later
//! Local terminals that run in the session host (see [`crate::session_host`]): started there
//! instead of in a pseudo terminal of the app's own, or attached to again after the app
//! restarted. Closing the tab ends the terminal; the app quitting, crashing or the vault locking
//! only detaches it (see [`EventSink::keeps_running`]).

use super::{EventSink, Input, SessionEvent, SessionPhase};
use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::session_host::{Hosts, Meta};
use portable_pty::CommandBuilder;
use session_host::client::Events;
use session_host::{Client, CreateSpec, HostEvent, SessionId, SessionInfo};
use std::sync::Arc;
use tauri::Manager as _;
use tokio::sync::mpsc;

/// A terminal the host runs, attached to this app.
pub struct Hosted {
    client: Arc<Client>,
    info: SessionInfo,
    events: Events,
    reattached: bool,
}

impl std::fmt::Debug for Hosted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Hosted")
            .field("id", &self.info.id)
            .field("reattached", &self.reattached)
            .finish_non_exhaustive()
    }
}

/// What `cmd` runs, as the host needs it: the program, its arguments, its whole environment
/// and its directory.
fn spec_of(cmd: &CommandBuilder, cols: u16, rows: u16, nonce: &str, meta: &Meta) -> CreateSpec {
    let mut argv = cmd
        .get_argv()
        .iter()
        .map(|a| a.to_string_lossy().into_owned());
    let program = argv.next().unwrap_or_default();
    let env: Vec<(String, String)> = cmd
        .iter_full_env_as_str()
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect();
    let resume_token = env
        .iter()
        .find(|(k, _)| k == term_intel::resume::TOKEN_ENV)
        .map(|(_, v)| v.clone());
    CreateSpec {
        program,
        args: argv.collect(),
        env,
        cwd: cmd.get_cwd().map(|d| d.to_string_lossy().into_owned()),
        cols,
        rows,
        nonce: nonce.to_owned(),
        resume_token,
        meta: serde_json::to_string(meta).unwrap_or_default(),
    }
}

/// Starts `cmd` in this build's session host (started if needed) for session `id`, if the open
/// vault can own it. `label` is the tab's default name.
pub(crate) fn create(
    app: &tauri::AppHandle,
    id: &str,
    cmd: &CommandBuilder,
    label: &str,
    profile_id: Option<String>,
    (cols, rows): (u16, u16),
    sink: &EventSink,
) -> CmdResult<Hosted> {
    let owner = crate::session_host::owner(app)
        .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
    let described = app
        .state::<super::SessionManager>()
        .get(id)
        .map(|(info, _)| info)
        .unwrap_or_default();
    let meta = Meta {
        owner,
        label: label.to_owned(),
        profile_id,
        shell: described.shell,
        os: described.os,
        wsl_distro: described.wsl_distro,
        terminal: Some(id.to_owned()),
        control_key: sink.control().map(|c| c.key.to_owned()),
        job: None,
    };
    let spec = spec_of(cmd, cols, rows, sink.nonce(), &meta);
    if let Err(e) = spec.check() {
        return Err(CmdError::invalid(e));
    }
    let hosts = app.state::<Hosts>();
    let (client, (info, events)) = tauri::async_runtime::block_on(async {
        let client = hosts.primary().await?;
        let created = client
            .create(spec)
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?;
        CmdResult::Ok((client, created))
    })?;
    Ok(Hosted {
        client,
        info,
        events,
        reattached: false,
    })
}

/// The terminal `hosted_id` of the open vault, if a host runs it (for its nonce, before the
/// session is registered).
pub fn lookup(app: &tauri::AppHandle, hosted_id: &str) -> CmdResult<(Arc<Client>, SessionInfo)> {
    let gone = || CmdError::new(ErrorCode::NotFound, "the terminal has ended");
    let id = SessionId::parse(hosted_id).ok_or_else(gone)?;
    let owner = crate::session_host::owner(app).ok_or_else(gone)?;
    let hosts = app.state::<Hosts>();
    tauri::async_runtime::block_on(hosts.find(&owner, id)).ok_or_else(gone)
}

/// Attaches to a terminal found with [`lookup`] at `cols` × `rows`.
pub fn attach(
    client: Arc<Client>,
    found: &SessionInfo,
    (cols, rows): (u16, u16),
) -> CmdResult<Hosted> {
    let (info, events) = tauri::async_runtime::block_on(client.attach(found.id, cols, rows))
        .map_err(|e| {
            if e.is_not_found() {
                CmdError::new(ErrorCode::NotFound, "the terminal has ended")
            } else {
                CmdError::internal(e.to_string())
            }
        })?;
    Ok(Hosted {
        client,
        info,
        events,
        reattached: true,
    })
}

/// The `SessionInfo` (for agents and the local AI) of a terminal the host runs.
pub fn describe(info: &SessionInfo, out: &mut super::SessionInfo) {
    let meta = Meta::read(info);
    out.shell = meta.shell;
    out.os = meta.os;
    out.wsl_distro = meta.wsl_distro;
    out.opened_at = i64::try_from(info.started_at).unwrap_or(out.opened_at);
}

fn program(p: session_host::ResumeProgram) -> super::ResumeProgram {
    super::ResumeProgram {
        argv: p.argv,
        cwd: p.cwd,
        first: p.first,
    }
}

/// Wires terminal `hosted` to session `id`: input and resizes go to the host, its output and
/// events come back, recorded like any local terminal's as `label`.
pub(crate) fn run(
    app: &tauri::AppHandle,
    id: String,
    hosted: Hosted,
    label: &str,
    mut input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) {
    let Hosted {
        client,
        info,
        mut events,
        reattached,
    } = hosted;
    let hid = info.id;
    // The host keeps the programs registered for resuming (it saw them while detached).
    sink.disable_resume();
    // Its background blocks run there too. A terminal attached to again gets the place its
    // shell was started with (its integration knows whether to send commands there), and the
    // blocks that ran meanwhile come back with it.
    let owner = crate::session_host::owner(app).unwrap_or_default();
    let parent = super::jobs::HostedParent {
        client: client.clone(),
        id: hid,
        owner,
    };
    match sink.place() {
        Some(super::jobs::Place::Hosted(slot)) => {
            let _ = slot.set(parent);
        }
        None if reattached && Meta::read(&info).wsl_distro.is_none() => {
            let slot = std::sync::Arc::new(std::sync::OnceLock::new());
            let _ = slot.set(parent);
            sink.set_place(super::jobs::Place::Hosted(slot));
        }
        Some(_) | None => {}
    }
    if reattached
        && let Some(super::jobs::Place::Hosted(slot)) = sink.place()
        && let Some(parent) = slot.get()
    {
        let (app, id, sink) = (app.clone(), id.clone(), sink.clone());
        let parent = super::jobs::HostedParent {
            client: parent.client.clone(),
            id: parent.id,
            owner: parent.owner.clone(),
        };
        let size = (info.cols, info.rows);
        tauri::async_runtime::spawn(async move {
            super::jobs::reattach(&app, &id, sink, &parent, size).await;
        });
    }
    sink.event(SessionEvent::Hosted {
        hosted_id: hid.to_string(),
        reattached,
        screen: u32::try_from(info.screen).unwrap_or(u32::MAX),
    });
    sink.status(SessionPhase::Connected);
    let rec = super::record::Recorder::start(
        app,
        session_log::SessionKind::Local,
        None,
        label,
        info.cols,
        info.rows,
        sink.nonce(),
    );
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        /// How the loop ended.
        enum End {
            /// Locked or quitting (or the app is going away): it keeps running there.
            Detach,
            /// The tab was closed: the terminal ends.
            Close,
            Ended(Option<String>, bool),
        }
        // Resizes are not waited for: nothing here needs their answers.
        let end = loop {
            tokio::select! {
                msg = input.recv() => match msg {
                    Some(Input::Data(d)) => {
                        if client.input(hid, &d).await.is_err() {
                            break End::Ended(Some(LOST.to_owned()), true);
                        }
                    }
                    Some(Input::Resize { cols, rows }) => {
                        let _ = client.tell_resize(hid, cols, rows).await;
                        rec.resize(cols, rows);
                    }
                    Some(Input::Close) if sink.keeps_running() => break End::Detach,
                    None => break End::Detach,
                    Some(Input::Close) => break End::Close,
                },
                // Not while the terminal in the UI is behind (see `flow`): the session host is
                // asked to hold the session's output back meanwhile (see `Events`), and the
                // program waits once the host's queue is full; input still goes through.
                ev = async { sink.writable().await; events.recv().await } => match ev {
                    Some(HostEvent::Output(d)) => {
                        rec.output(&d);
                        sink.output(d);
                    }
                    Some(HostEvent::Resume(p)) => sink.event(SessionEvent::ProgramResume {
                        program: p.map(program),
                    }),
                    Some(HostEvent::Exited(code)) => {
                        let reason = code
                            .filter(|c| *c != 0)
                            .map(|c| format!("shell exited with status {c}"));
                        break End::Ended(reason, false);
                    }
                    Some(HostEvent::Detached) => {
                        break End::Ended(Some(ELSEWHERE.to_owned()), false);
                    }
                    Some(HostEvent::Lost) | None => break End::Ended(Some(LOST.to_owned()), true),
                },
            }
        };
        // Its events are not taken from here: a hold on them ends (see `Events`).
        drop(events);
        let (reason, error) = match end {
            End::Detach => {
                let _ = client.detach(hid).await;
                (None, false)
            }
            End::Close => {
                client.forget(hid);
                let _ = client.close(hid).await;
                (None, false)
            }
            End::Ended(reason, error) => (reason, error),
        };
        sink.closed(reason, error);
        super::finish(&app, &id);
        let _ = tauri::async_runtime::spawn_blocking(move || rec.finish()).await;
    });
}

/// Why a terminal closed whose host went away.
const LOST: &str = "the session host stopped";
/// Why a terminal closed that another window attached to.
const ELSEWHERE: &str = "the terminal was opened elsewhere";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn specs_carry_the_whole_command() {
        let mut cmd = CommandBuilder::new("/bin/zsh");
        cmd.args(["-l"]);
        cmd.env("OSC7577_TOKEN", "abcdefghijklmnopqrstuvwxyz012345");
        cmd.cwd("/tmp");
        let meta = Meta {
            owner: "personal".into(),
            label: "zsh".into(),
            ..Meta::default()
        };
        // Random per run (not a hard-coded value).
        let nonce = uuid::Uuid::now_v7().simple().to_string();
        let spec = spec_of(&cmd, 80, 24, &nonce, &meta);
        assert_eq!(spec.nonce, nonce);
        assert_eq!(spec.program, "/bin/zsh");
        assert_eq!(spec.args, ["-l"]);
        assert_eq!(spec.cwd.as_deref(), Some("/tmp"));
        assert_eq!(
            spec.resume_token.as_deref(),
            Some("abcdefghijklmnopqrstuvwxyz012345")
        );
        // This process's environment comes along: the host's own is not passed on.
        let home = std::env::var("HOME").ok();
        if let Some(home) = home {
            assert!(spec.env.iter().any(|(k, v)| k == "HOME" && *v == home));
        }
        assert_eq!(spec.check(), Ok(()));
        let back: Meta = serde_json::from_str(&spec.meta).unwrap_or_default();
        assert_eq!(back, meta);
    }
}
