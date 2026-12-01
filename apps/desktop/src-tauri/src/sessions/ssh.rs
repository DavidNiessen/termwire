// SPDX-License-Identifier: GPL-3.0-or-later
//! SSH and Mosh sessions on top of `ssh-engine` and `mosh-proto`.

use super::record::Recorder;
use super::resolve::SshPlan;
use super::{EventSink, Input, SessionPhase};
use crate::error::CmdResult;
use crate::net::{self, Asker};
use crate::prefs::{SshIntegration, TerminalPrefs};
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
    mut input: mpsc::UnboundedReceiver<Input>,
    sink: &EventSink,
) {
    sink.status(SessionPhase::Connecting);
    let conn = match net::connect(app, &plan, Asker::Session(sink.clone())).await {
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
    let x11 = if plan.x11_forwarding {
        match x11_forward() {
            Ok(x11) => Some(x11),
            Err(e) => {
                sink.output(format!("[X11 forwarding is off: {e}]\r\n").as_bytes());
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
        env: shell_env(&plan.env, prefs.shell_integration, sink.nonce()),
        agent_forwarding: plan.agent_forwarding,
        command: None,
        x11,
    };
    // Like Warp's SSH wrapper: the session starts the login shell with integration loaded
    // instead of typing a loader into it.
    let start = prefs.shell_integration && prefs.ssh_integration == SshIntegration::Auto;
    let opened = if start {
        open_with_integration(&conn, request, sink.nonce()).await
    } else {
        conn.open_shell(request)
            .await
            .map(|(s, e)| (s, e, Vec::new()))
            .map_err(|e| e.to_string())
    };
    let (shell, mut events, early) = match opened {
        Ok(s) => s,
        Err(e) => {
            sink.closed(Some(e), true);
            conn.close().await;
            return;
        }
    };
    sink.status(SessionPhase::Connected);
    if shell.x11_refused() {
        sink.output(
            b"[the server refused X11 forwarding; check X11Forwarding and xauth there]\r\n",
        );
    }
    super::probe::spawn(app, &conn, plan.host_id, &prefs);
    if prefs.autocomplete {
        attach_files(app, id, &conn);
    }
    let mut rec = Recorder::start(app, plan.host_id, &plan.label, cols, rows, sink.nonce());
    // Directory listings the shell reports (for completing file names without SFTP) go to
    // the completer, not to the screen or the recording.
    let mut listings = term_intel::listing::ListingFilter::new();
    let nonce = sink.nonce().to_owned();
    let mut shown = |d: &[u8]| -> Vec<u8> {
        let (out, reports) = listings.feed(d);
        for r in reports {
            if let Some(l) = term_intel::listing::parse_listing(&r, &nonce) {
                app.state::<crate::commands::complete::CompletionState>()
                    .report_listing(id, l);
            }
        }
        out
    };
    if !early.is_empty() {
        let early = shown(&early);
        rec.output(&early);
        sink.output(&early);
    }
    if let Some(script) = &plan.startup_script {
        let mut s = script.clone();
        if !s.ends_with('\n') {
            s.push('\n');
        }
        let _ = shell.write(s.as_bytes()).await;
    }
    let closed = loop {
        tokio::select! {
            ev = events.recv() => match ev {
                Some(ShellEvent::Data(d) | ShellEvent::ExtendedData { data: d, .. }) => {
                    let d = shown(&d);
                    rec.output(&d);
                    sink.output(&d);
                }
                Some(ShellEvent::ExitStatus(code)) => {
                    if code != 0 {
                        sink.output(format!("\r\n[exit status {code}]\r\n").as_bytes());
                    }
                }
                Some(ShellEvent::Closed | ShellEvent::Eof) | None => break None,
                Some(_) => {}
            },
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
                let network = reason.category == CloseCategory::Network;
                sink.closed(network.then(|| "network".to_owned()), false);
                rec.finish();
                return;
            }
        }
    };
    let _ = closed;
    rec.finish();
    conn.close().await;
    sink.closed(None, false);
}

/// How long the start command gets to report that the login shell is starting.
const START_WAIT: std::time::Duration = std::time::Duration::from_secs(4);
/// Output held back while waiting for it (beyond it, the session goes on as it is).
const START_HOLD: usize = 64 * 1024;

/// Opens the terminal with [`term_intel::scripts::ssh_start_command`], which starts the login
/// shell with shell integration. If the server cannot run it (a Windows server whose shell is
/// cmd or PowerShell, a restricted shell) the channel ends before the start marker: then a plain
/// shell is opened instead, and what the failed command printed is not shown. A server that
/// forces its own command never prints the marker but keeps running: it goes on as it is.
/// Returns the output read meanwhile, to be shown first.
async fn open_with_integration(
    conn: &ssh_engine::Connection,
    request: ShellRequest,
    nonce: &str,
) -> Result<(ssh_engine::ShellHandle, mpsc::Receiver<ShellEvent>, Vec<u8>), String> {
    let plain = request.clone();
    let started = ShellRequest {
        command: Some(term_intel::scripts::ssh_start_command(nonce)),
        ..request
    };
    let marker = format!("\x1b]633;P;{}=", term_intel::scripts::HOOK);
    if let Ok((shell, mut events)) = conn.open_shell(started).await {
        let deadline = tokio::time::Instant::now() + START_WAIT;
        let mut held = Vec::new();
        loop {
            match tokio::time::timeout_at(deadline, events.recv()).await {
                Ok(Some(ShellEvent::Data(d) | ShellEvent::ExtendedData { data: d, .. })) => {
                    held.extend_from_slice(&d);
                    let found = held.windows(marker.len()).any(|w| w == marker.as_bytes());
                    if found || held.len() > START_HOLD {
                        return Ok((shell, events, held));
                    }
                }
                // The command ended (or never started): the server cannot run it.
                Ok(
                    Some(
                        ShellEvent::ExitStatus(_)
                        | ShellEvent::ExitSignal { .. }
                        | ShellEvent::Closed
                        | ShellEvent::Eof,
                    )
                    | None,
                ) => break,
                // Still running without the marker (a forced command): go on with it.
                Err(_) => return Ok((shell, events, held)),
            }
        }
        let _ = shell.close().await;
        log::debug!("the SSH start command did not run; opening a plain shell");
    }
    conn.open_shell(plain)
        .await
        .map(|(s, e)| (s, e, Vec::new()))
        .map_err(|e| e.to_string())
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
                completions.attach(&id, fs);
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
    let _ = app.state::<crate::state::AppState>();
    loop {
        tokio::select! {
            ev = events.recv() => match ev {
                Some(mosh_proto::Event::Output(d)) => sink.output(&d),
                Some(mosh_proto::Event::Status(_)) => {}
                Some(mosh_proto::Event::Closed { .. }) | None => break,
            },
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
