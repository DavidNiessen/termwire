// SPDX-License-Identifier: GPL-3.0-or-later
//! SSH and Mosh sessions on top of `ssh-engine` and `mosh-proto`.

use super::backlog::Backlog;
use super::record::Recorder;
use super::resolve::SshPlan;
use super::{EventSink, Input, SessionEvent, SessionPhase};
use crate::error::CmdResult;
use crate::net::{self, Asker};
use crate::prefs::TerminalPrefs;
use ssh_engine::{CloseCategory, ShellEvent, ShellRequest, X11Error, X11Forward};
use tauri::Manager;
use term_intel::scripts::ENABLE_VAR;
use tokio::sync::mpsc;

pub fn spawn(
    app: &tauri::AppHandle,
    id: String,
    plan: SshPlan,
    cols: u16,
    rows: u16,
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        run(&app, &id, plan, cols, rows, input, &sink).await;
        super::finish(&app, &id);
    });
    Ok(())
}

async fn run(
    app: &tauri::AppHandle,
    id: &str,
    plan: SshPlan,
    cols: u16,
    rows: u16,
    input: mpsc::UnboundedReceiver<Input>,
    sink: &EventSink,
) {
    sink.status(SessionPhase::Connecting);
    let connect = Box::pin(net::connect(app, &plan, Asker::Session(sink.clone())));
    // Closing the tab while it connects (or asks for a host key or a password) ends it.
    let Some((connected, input)) = super::connect_or_close(input, connect).await else {
        sink.closed(None, false);
        return;
    };
    let conn = match connected {
        Ok(c) => c,
        Err(e) => {
            sink.closed(Some(e.message), true);
            return;
        }
    };
    touch_host(app, &plan);
    if let Some(cmd) = plan.mosh.clone() {
        run_mosh(app, &plan, &conn, &cmd, cols, rows, input, sink).await;
        return;
    }
    let prefs: TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    // Commands sent to the background run in hidden shells on channels of this connection.
    // The shell asks for them as `tw` asks for anything, through the files of the session's
    // SFTP channel, which the completion opens.
    if prefs.autocomplete {
        sink.set_place(super::jobs::Place::Ssh(conn.clone()));
    }
    let x11 = if plan.x11_forwarding {
        match x11_forward() {
            Ok(x11) => Some(x11),
            Err(e) => {
                sink.output(format!("[X11 forwarding is off: {e}]\r\n").into_bytes());
                None
            }
        }
    } else {
        None
    };
    let request = ShellRequest {
        term: plan.term_type.clone(),
        cols: u32::from(cols),
        rows: u32::from(rows),
        env: {
            let mut env = shell_env(&plan.env, prefs.shell_integration, sink.nonce());
            // Termwire draws the prompt (where the server accepts the variable; the typed
            // loader sets it otherwise).
            if prefs.shell_integration && prefs.prompt == crate::prefs::PromptStyle::Termwire {
                env.retain(|(k, _)| k != term_intel::scripts::PROMPT_VAR);
                env.push((term_intel::scripts::PROMPT_VAR.to_owned(), "1".to_owned()));
            }
            // Commands show as blocks: Termwire edits the command line itself.
            if prefs.shell_integration && prefs.block_rendering {
                env.retain(|(k, _)| k != term_intel::scripts::EDITOR_VAR);
                env.push((term_intel::scripts::EDITOR_VAR.to_owned(), "1".to_owned()));
            }
            // Programs may register how to resume them (where the server accepts the
            // variable; the shell integration script sets it otherwise).
            if let Some(token) = resume_token(&prefs, &plan, sink) {
                let name = term_intel::resume::TOKEN_ENV;
                env.retain(|(k, _)| k != name);
                env.push((name.to_owned(), token));
            }
            env
        },
        agent_forwarding: plan.agent_forwarding,
        command: None,
        x11,
    };
    let opened = conn
        .open_shell(request)
        .await
        .map(|(s, e)| (s, e, Vec::new()))
        .map_err(|e| e.to_string());
    let (shell, events, early) = match opened {
        Ok(s) => s,
        Err(e) => {
            sink.closed(Some(e), true);
            conn.close().await;
            return;
        }
    };
    sink.status(SessionPhase::Connected);
    // The terminal asks about, loads or leaves out shell integration (typed into the shell).
    sink.event(SessionEvent::ShellIntegration {
        mode: plan.shell_integration,
    });
    // Whether it runs a program again when it was reopened on start.
    sink.event(SessionEvent::ResumeMode {
        mode: plan.resume_programs,
    });
    if shell.x11_refused() {
        sink.output(
            b"[the server refused X11 forwarding; check X11Forwarding and xauth there]\r\n"
                .to_vec(),
        );
    }
    super::probe::spawn(app, &conn, plan.host_id, &prefs);
    // Detected ports are forwarded through this connection, and read from its machine.
    app.state::<crate::commands::ports::PortsState>()
        .attach(id, &conn, true);
    if prefs.autocomplete {
        attach_files(app, id, &conn);
    }
    let rec = Recorder::start(
        app,
        session_log::SessionKind::Ssh,
        plan.host_id,
        &plan.label,
        cols,
        rows,
        sink.nonce(),
    );
    pump(
        app,
        id,
        &conn,
        Shell {
            handle: shell,
            events,
            early,
            startup: plan.startup_script.as_deref(),
        },
        input,
        sink,
        &rec,
    )
    .await;
}

/// How long a shell whose output ended waits for its exit status and close.
const EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// A shell (or a program in a terminal) on an SSH connection, as it was opened.
pub(super) struct Shell<'a> {
    pub handle: ssh_engine::ShellHandle,
    pub events: mpsc::Receiver<ShellEvent>,
    /// Output that came before the shell was handed over.
    pub early: Vec<u8>,
    /// Typed into the shell once it starts.
    pub startup: Option<&'a str>,
}

/// Wires `shell` on `conn` to the session until either ends: output to the screen and the
/// recording (without the directory listings the shell reports, which go to the completer),
/// input and resizes to the shell. Closes `conn` when the shell ends.
#[allow(clippy::too_many_arguments)]
pub(super) async fn pump(
    app: &tauri::AppHandle,
    id: &str,
    conn: &ssh_engine::Connection,
    shell: Shell<'_>,
    mut input: mpsc::UnboundedReceiver<Input>,
    sink: &EventSink,
    rec: &Recorder,
) {
    let Shell {
        handle: shell,
        mut events,
        early,
        startup,
    } = shell;
    // Directory listings the shell reports (for completing file names without SFTP) go to
    // the completer, not to the screen or the recording.
    let mut listings = term_intel::listing::ListingFilter::new();
    let nonce = sink.nonce().to_owned();
    let mut shown = |d: Vec<u8>| -> Vec<u8> {
        let (out, reports) = listings.feed_owned(d);
        for r in reports {
            if let Some(l) = term_intel::listing::parse_listing(&r, &nonce) {
                app.state::<crate::commands::complete::CompletionState>()
                    .report_listing(id, l);
            }
        }
        out
    };
    if !early.is_empty() {
        let early = shown(early);
        rec.output(&early);
        sink.output(early);
    }
    if let Some(script) = startup {
        let mut s = script.to_owned();
        if !s.ends_with('\n') {
            s.push('\n');
        }
        let _ = shell.write(s.as_bytes()).await;
    }
    // Read on while the terminal in the UI is behind: the connection must not wait for it
    // (see `backlog`).
    let mut backlog = Backlog::default();
    // After the shell's end of output, its exit status and the channel's close follow:
    // waited for, a while.
    let mut eof = false;
    let given_up = tokio::time::sleep(EXIT_GRACE);
    tokio::pin!(given_up);
    let closed = loop {
        sink.output_from(&mut backlog);
        tokio::select! {
            () = &mut given_up, if eof => break None,
            ev = events.recv() => match ev {
                Some(ShellEvent::Data(d) | ShellEvent::ExtendedData { data: d, .. }) => {
                    let d = shown(d);
                    rec.output(&d);
                    backlog.push(d, |old| sink.skipped(&old));
                }
                Some(ShellEvent::ExitStatus(code)) => {
                    if code != 0 {
                        let note = format!("\r\n[exit status {code}]\r\n").into_bytes();
                        backlog.push(note, |old| sink.skipped(&old));
                    }
                }
                Some(ShellEvent::Eof) if !eof => {
                    eof = true;
                    given_up.as_mut().reset(tokio::time::Instant::now() + EXIT_GRACE);
                }
                Some(ShellEvent::Closed) | None => break None,
                Some(_) => {}
            },
            // The UI caught up: what waits goes on (above).
            () = sink.writable(), if !backlog.is_empty() => {}
            msg = input.recv() => match msg {
                Some(Input::Data(d)) => { let _ = shell.write(&d).await; }
                Some(Input::Resize { cols, rows }) => {
                    rec.resize(cols, rows);
                    let _ = shell.resize(u32::from(cols), u32::from(rows)).await;
                }
                Some(Input::Close) | None => {
                    let _ = shell.close().await;
                    break Some(());
                }
            },
            reason = conn.closed() => {
                sink.output_all(&mut backlog);
                let network = reason.category == CloseCategory::Network;
                sink.closed(network.then(|| "network".to_owned()), false);
                rec.finish();
                return;
            }
        }
    };
    let _ = closed;
    sink.output_all(&mut backlog);
    rec.finish();
    conn.close().await;
    sink.closed(None, false);
}

/// The local display that X11 connections are forwarded to: `$DISPLAY`, or where the usual X
/// server of the platform listens when it is not set (XQuartz on macOS, VcXsrv or X410 on
/// Windows). Phones and tablets have no X server.
fn x11_forward() -> Result<X11Forward, X11Error> {
    if cfg!(mobile) {
        return Err(X11Error::NoDisplay);
    }
    let display = std::env::var("DISPLAY")
        .ok()
        .filter(|d| !d.trim().is_empty());
    let fallback = if cfg!(windows) {
        Some("localhost:0")
    } else if cfg!(target_os = "macos") {
        Some(":0")
    } else {
        None
    };
    match display.as_deref().or(fallback) {
        Some(d) => X11Forward::new(d, None),
        None => Err(X11Error::NoDisplay),
    }
}

/// Opens SFTP channels on the terminal's own connection so autocomplete can list remote
/// directories and find commands without a second login. Servers without SFTP just get no
/// remote suggestions.
fn attach_files(app: &tauri::AppHandle, id: &str, conn: &ssh_engine::Connection) {
    let (app, id, conn) = (app.clone(), id.to_owned(), conn.clone());
    tauri::async_runtime::spawn(async move {
        // Listings go through their own channel, read with a size limit.
        let channels = match conn.sftp().await {
            Ok(sftp) => conn.sftp_raw().await.map(|lister| (sftp, lister)),
            Err(e) => Err(e),
        };
        match channels {
            Ok((sftp, lister)) => {
                let completions = app.state::<crate::commands::complete::CompletionState>();
                let fs = std::sync::Arc::new(sftp_engine::Remote::with_lister(sftp, lister));
                let exec = std::sync::Arc::new(container_engine::exec::SshExec::new(conn.clone()));
                completions.attach(&id, fs, exec);
                // The session may have ended (and been detached) while the channel opened:
                // check after attaching, so a late attach is undone either way.
                if app.state::<super::SessionManager>().get(&id).is_none() {
                    completions.detach(&id);
                }
            }
            Err(e) => log::debug!("no SFTP for autocomplete: {e}"),
        }
    });
}

/// Environment for the shell channel: the host's variables, plus the switch that activates
/// the shell integration scripts (when the server accepts it, see `AcceptEnv`). Its value is
/// the session's nonce, which a host's own value cannot replace.
/// The program resume token for an SSH session's shell, if the settings offer resuming there:
/// on in the app (see [`TerminalPrefs::offers_resume`]), with shell integration (which carries
/// the token to shells that do not accept the variable), and not off for the host.
fn resume_token(prefs: &TerminalPrefs, plan: &SshPlan, sink: &EventSink) -> Option<String> {
    let off = plan.resume_programs == Some(core_model::ProgramResumeMode::Off)
        || plan.shell_integration == core_model::ShellIntegrationMode::Off;
    if off || !prefs.shell_integration || !prefs.offers_resume() {
        return None;
    }
    sink.enable_resume(false)
}

fn shell_env(
    host_env: &[(String, String)],
    shell_integration: bool,
    nonce: &str,
) -> Vec<(String, String)> {
    let mut env = host_env.to_vec();
    if shell_integration {
        env.retain(|(k, _)| k != ENABLE_VAR);
        let value = if nonce.is_empty() { "1" } else { nonce };
        env.push((ENABLE_VAR.to_owned(), value.to_owned()));
    }
    env
}

#[allow(clippy::too_many_arguments)]
async fn run_mosh(
    app: &tauri::AppHandle,
    plan: &SshPlan,
    conn: &ssh_engine::Connection,
    server_command: &str,
    cols: u16,
    rows: u16,
    mut input: mpsc::UnboundedReceiver<Input>,
    sink: &EventSink,
) {
    let out = match conn.exec(server_command).await {
        Ok(o) => o,
        Err(e) => {
            sink.closed(Some(format!("could not start mosh-server: {e}")), true);
            return;
        }
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let Some((port, key)) = mosh_proto::find_mosh_connect(&text) else {
        sink.closed(
            Some("mosh-server did not start (is mosh installed on the host?)".into()),
            true,
        );
        return;
    };
    let Some(target) = plan.hops.last() else {
        return;
    };
    let addr = match tokio::net::lookup_host((target.host.as_str(), port)).await {
        Ok(mut a) => a.next(),
        Err(_) => None,
    };
    let Some(addr) = addr else {
        sink.closed(
            Some("could not resolve the Mosh server address".into()),
            true,
        );
        return;
    };
    // The SSH connection is only needed for bootstrapping.
    conn.close().await;
    let (session, mut events) = match mosh_proto::Session::connect_with(
        addr,
        &key,
        cols,
        rows,
        mosh_proto::SessionConfig::default(),
    )
    .await
    {
        Ok(s) => s,
        Err(e) => {
            sink.closed(Some(format!("mosh: {e}")), true);
            return;
        }
    };
    sink.status(SessionPhase::Connected);
    sink.event(SessionEvent::ShellIntegration {
        mode: plan.shell_integration,
    });
    let rec = Recorder::start(
        app,
        session_log::SessionKind::Mosh,
        plan.host_id,
        &plan.label,
        cols,
        rows,
        sink.nonce(),
    );
    // Read on while the terminal in the UI is behind: the session serves input and keepalives
    // only while its events are taken (see `backlog`).
    let mut backlog = Backlog::default();
    loop {
        sink.output_from(&mut backlog);
        tokio::select! {
            ev = events.recv() => match ev {
                Some(mosh_proto::Event::Output(d)) => {
                    rec.output(&d);
                    backlog.push(d, |old| sink.skipped(&old));
                }
                // The server's screen took a new size: the output after it is drawn for that
                // size, so the log resizes here rather than when the window was resized.
                Some(mosh_proto::Event::Status(mosh_proto::Status::RemoteResize { cols, rows })) => {
                    rec.resize(cols, rows);
                }
                Some(mosh_proto::Event::Status(_)) => {}
                Some(mosh_proto::Event::Closed { .. }) | None => break,
            },
            // The UI caught up: what waits goes on (above).
            () = sink.writable(), if !backlog.is_empty() => {}
            msg = input.recv() => match msg {
                Some(Input::Data(d)) => { let _ = session.write(&d).await; }
                Some(Input::Resize { cols, rows }) => { let _ = session.resize(cols, rows).await; }
                Some(Input::Close) | None => {
                    let _ = session.close().await;
                    break;
                }
            }
        }
    }
    sink.output_all(&mut backlog);
    rec.finish();
    sink.closed(None, false);
}

fn touch_host(app: &tauri::AppHandle, plan: &SshPlan) {
    let Some(hid) = plan.host_id else { return };
    let state = app.state::<crate::state::AppState>();
    let _ = state.with_vault(|v| {
        if let Some(mut h) = v.get::<core_model::Host>(&hid.to_string())? {
            h.last_connected_at = Some(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_or(0, |d| d.as_millis() as i64),
            );
            v.put(&h)?;
        }
        Ok(())
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_integration_adds_the_switch_once() {
        let host = vec![("LANG".to_owned(), "C.UTF-8".to_owned())];
        // Random per run (not a hard-coded value).
        let nonce = uuid::Uuid::now_v7().simple().to_string();
        let nonce = nonce.as_str();
        assert_eq!(shell_env(&host, false, nonce), host);
        let env = shell_env(&host, true, nonce);
        assert_eq!(env.len(), 2);
        assert_eq!(env[1], (ENABLE_VAR.to_owned(), nonce.to_owned()));
        assert_eq!(shell_env(&env, true, nonce), env);
        let mut own = host.clone();
        own.push((ENABLE_VAR.to_owned(), "1".to_owned()));
        assert_eq!(shell_env(&own, true, nonce), env);
        let no_nonce = String::new();
        assert_eq!(shell_env(&host, true, &no_nonce)[1].1, "1");
    }
}
