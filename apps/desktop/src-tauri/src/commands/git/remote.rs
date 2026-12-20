// SPDX-License-Identifier: GPL-3.0-or-later
//! Talking to remotes: fetching, pulling, pushing and publishing branches, and a repository's
//! remotes.
//!
//! Network calls keep the rules of the module (no terminal, no editor, no pager, hooks and
//! filters only in trusted folders…) and add:
//! - Transports: https, http, ssh and repositories on disk (`file`); `git://` only in trusted
//!   folders; never `ext::` or other remote helpers given in a URL, and a repository that
//!   names a remote helper itself (`remote.<name>.vcs`) is refused outside trusted folders.
//! - Outside trusted folders (and on servers), what git starts to reach a remote comes from the
//!   user's own and the system's configuration, never the repository's: `core.sshCommand`,
//!   `ssh.variant`, credential helpers, `core.askPass`, the programs for `upload-pack` and
//!   `receive-pack`, signing programs. Submodules are not fetched or pushed there.
//! - On this device git and ssh run with the user's setup: the login shell's `PATH`, proxy and
//!   certificate variables and SSH agent; credential helpers work as in a terminal. When they
//!   need to ask (a password, a key passphrase, an unknown host key), the app asks
//!   ([`crate::askpass`]); background fetches never ask. On servers git uses the server's
//!   credentials and fails where it would have to ask.
//! - Progress streams to the UI. An operation can be stopped, and stops after
//!   [`NETWORK_IDLE`] without any output.
//! - Outside trusted folders, pushing is refused when the repository has a `pre-push` hook
//!   (Git LFS uploads its files there), and pulling when it sets up merge drivers; filtered
//!   files are refused as when switching branches.

use std::collections::HashMap;
use std::time::Instant;

use parking_lot::Mutex;
use tauri::Manager as _;
use tauri::ipc::Channel;
use tokio::sync::watch;

use super::{
    CmdError, CmdResult, Deserialize, Duration, ErrorCode, FsSource, GitOutput, KEPT_ENV,
    MAX_SMALL_OUTPUT, MAX_STDERR, Path, Runner, Serialize, Type, UNSET_ENV, check_branch_name,
    check_path, check_start_point, git_error, hooks_dir, hooks_in, local_env, need_runner,
    read_capped, refuse_filtered_checkout, remote_script, repo_config, signing_overrides, text,
    would_overwrite, write_overrides,
};
use crate::askpass::{Askpass, Question, QuestionKind};
use crate::net::PromptBroker;
use crate::sessions::{PromptLine, PromptOrigin, PromptResponse, SessionEvent};

/// A network operation stops after this long without output from git (questions included:
/// they time out after 10 minutes).
const NETWORK_IDLE: Duration = Duration::from_mins(15);
/// How often progress goes to the UI at most.
const PROGRESS_EVERY: Duration = Duration::from_millis(100);
/// Lines of git's messages kept for errors and results.
const MAX_MESSAGE_LINES: usize = 200;
/// The longest remote URL accepted.
const MAX_URL: usize = 2048;

/// Variables of the login shell (and of this process) that git needs to reach remotes the
/// way it does in a terminal: proxies, certificates, the SSH agent, where helpers are.
const NETWORK_ENV: &[&str] = &[
    "PATH",
    "SSH_AUTH_SOCK",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "CURL_CA_BUNDLE",
    "GIT_SSL_CAINFO",
    "GIT_SSL_CAPATH",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_HOST",
];

// --- Types ----------------------------------------------------------------------------------

/// A remote of a repository.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitRemote {
    pub name: String,
    /// Where it fetches from.
    pub url: Option<String>,
    /// Where it pushes to, when that is set apart (`remote.<name>.pushurl`).
    pub push_url: Option<String>,
}

/// What a network operation reports while it runs.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum GitNetEvent {
    /// git's progress: the phase as git names it (`Receiving objects`) and how far it is.
    Progress { phase: String, percent: Option<u8> },
    /// ssh tells the user something while it waits (touch your security key); `None`: over.
    Notice { text: Option<String> },
}

/// How to bring in the upstream's commits.
#[derive(Debug, Clone, Copy, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GitPullMode {
    /// As the repository's configuration says (`pull.rebase`, `branch.<name>.rebase`,
    /// `pull.ff`), like `git pull`.
    Default,
    Merge,
    Rebase,
}

/// What a pull did.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPullResult {
    /// The branch moved.
    pub updated: bool,
    /// Files with conflicts: the merge or rebase stopped and waits for them.
    pub conflicts: Vec<String>,
    /// The pull rebased (else it merged), for what to do about conflicts.
    pub rebased: bool,
    /// The local changes that were stashed for the pull did not apply cleanly afterwards:
    /// they are kept in the stash.
    pub stash_kept: bool,
}

/// Why a push was refused by the remote.
#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GitPushRejection {
    /// The remote has commits the branch does not: pull first.
    Behind,
    /// A force push found the remote changed since the last fetch.
    Stale,
}

/// What a push did.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResult {
    /// The remote refused (nothing was pushed for that branch).
    pub rejected: Option<GitPushRejection>,
}

// --- Running operations ---------------------------------------------------------------------

/// Network operations that are running, by the id the UI gave them, to stop them.
#[derive(Default)]
pub struct GitOps {
    running: Mutex<HashMap<String, watch::Sender<bool>>>,
}

/// One network operation while it runs.
pub(super) struct NetOp {
    events: Channel<GitNetEvent>,
    stop: watch::Receiver<bool>,
    /// Where git's and ssh's questions are asked; `None`: they fail where they would ask
    /// (background fetches).
    asker: Option<tauri::AppHandle>,
    /// What questions name (the repository's folder).
    target: String,
    _running: Option<Running>,
}

/// Keeps an operation in [`GitOps`] while it runs.
struct Running {
    app: tauri::AppHandle,
    id: String,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.app.state::<GitOps>().running.lock().remove(&self.id);
    }
}

fn check_op(id: &str) -> CmdResult<()> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(CmdError::invalid("invalid operation id"));
    }
    Ok(())
}

impl NetOp {
    /// Operation `id` (stopped with [`git_stop`]) in the repository at `root`.
    pub(super) fn start(
        app: &tauri::AppHandle,
        id: &str,
        root: &str,
        events: Channel<GitNetEvent>,
        interactive: bool,
    ) -> CmdResult<Self> {
        check_op(id)?;
        let (tx, rx) = watch::channel(false);
        {
            let ops = app.state::<GitOps>();
            let mut running = ops.running.lock();
            if running.contains_key(id) {
                return Err(CmdError::invalid("the operation is running"));
            }
            running.insert(id.to_owned(), tx);
        }
        let target = Path::new(root)
            .file_name()
            .map_or_else(|| root.to_owned(), |n| n.to_string_lossy().into_owned());
        Ok(Self {
            events,
            stop: rx,
            asker: interactive.then(|| app.clone()),
            target,
            _running: Some(Running {
                app: app.clone(),
                id: id.to_owned(),
            }),
        })
    }
}

/// The environment of a network call on this device: the user's setup (see the module
/// documentation), without what points git elsewhere.
async fn network_env(trusted: bool) -> Vec<(String, String)> {
    let mut env = local_env(trusted).await;
    if trusted {
        // Already the login shell's environment.
        return env;
    }
    let shell = tokio::task::spawn_blocking(crate::shell_env::vars)
        .await
        .unwrap_or_default();
    let own = std::env::vars().filter(|(k, _)| !KEPT_ENV.contains(&k.as_str()));
    for (k, v) in own.chain(shell) {
        if !NETWORK_ENV.contains(&k.as_str()) || UNSET_ENV.contains(&k.as_str()) {
            continue;
        }
        env.retain(|(e, _)| *e != k);
        env.push((k, v));
    }
    env
}

/// Reads git's progress and messages from its stderr.
#[derive(Default)]
pub(crate) struct ProgressParser {
    partial: Vec<u8>,
    messages: std::collections::VecDeque<String>,
    sent: Option<(Instant, String, Option<u8>)>,
}

/// A progress line of git (`Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s`,
/// `remote: Enumerating objects: 5, done.`): its phase and percentage.
pub(crate) fn parse_progress(line: &str) -> Option<(String, Option<u8>)> {
    let line = line.strip_prefix("remote:").unwrap_or(line).trim();
    let (phase, rest) = line.split_once(':')?;
    if phase.is_empty()
        || phase.len() > 40
        || !phase.chars().all(|c| c.is_ascii_alphabetic() || c == ' ')
    {
        return None;
    }
    let rest = rest.trim_start();
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let after = &rest[digits..];
    if after.starts_with('%') {
        let percent = rest[..digits].parse::<u16>().ok().map(|p| p.min(100));
        Some((phase.to_owned(), percent.and_then(|p| u8::try_from(p).ok())))
    } else if after.is_empty() || after.starts_with(',') {
        Some((phase.to_owned(), None))
    } else {
        None
    }
}

impl ProgressParser {
    pub(crate) fn feed(&mut self, data: &[u8], send: &mut impl FnMut(GitNetEvent)) {
        for &b in data {
            if b == b'\r' || b == b'\n' {
                self.line(send);
            } else if self.partial.len() < 4096 {
                self.partial.push(b);
            }
        }
    }

    pub(crate) fn finish(&mut self, send: &mut impl FnMut(GitNetEvent)) {
        self.line(send);
    }

    fn line(&mut self, send: &mut impl FnMut(GitNetEvent)) {
        let raw = std::mem::take(&mut self.partial);
        let line = text(&raw);
        let line = line.trim_end();
        if line.trim().is_empty() {
            return;
        }
        if let Some((phase, percent)) = parse_progress(line) {
            let now = Instant::now();
            let due = match &self.sent {
                None => true,
                Some((at, p, pct)) => {
                    *p != phase
                        || (percent == Some(100) && *pct != Some(100))
                        || now.duration_since(*at) >= PROGRESS_EVERY
                }
            };
            if due {
                self.sent = Some((now, phase.clone(), percent));
                send(GitNetEvent::Progress { phase, percent });
            }
            return;
        }
        if self.messages.len() == MAX_MESSAGE_LINES {
            self.messages.pop_front();
        }
        self.messages.push_back(line.to_owned());
    }

    /// git's messages (everything but progress), for errors and results.
    pub(crate) fn messages(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for m in &self.messages {
            out.extend_from_slice(m.as_bytes());
            out.push(b'\n');
        }
        out
    }
}

/// Shows question `q` from git or ssh and hands back the answer.
fn answer(op: &NetOp, q: Question) {
    let Some(app) = op.asker.clone() else {
        return;
    };
    let events = op.events.clone();
    let target = op.target.clone();
    tauri::async_runtime::spawn(async move {
        let Question {
            prompt,
            kind,
            reply,
            over,
        } = q;
        if kind == QuestionKind::Notice {
            let _ = events.send(GitNetEvent::Notice {
                text: Some(prompt.trim().to_owned()),
            });
            let _ = over.await;
            let _ = events.send(GitNetEvent::Notice { text: None });
            drop(reply);
            return;
        }
        let confirm = kind == QuestionKind::Confirm;
        let question = prompt.trim().to_owned();
        let over = async {
            let _ = over.await;
        };
        let mut response = PromptBroker::ask_until(
            &app,
            |prompt_id| SessionEvent::Auth {
                prompt_id,
                target,
                origin: PromptOrigin::Program,
                name: String::new(),
                instructions: if confirm {
                    question.clone()
                } else {
                    String::new()
                },
                prompts: if confirm {
                    Vec::new()
                } else {
                    vec![PromptLine {
                        text: question.clone(),
                        echo: kind == QuestionKind::Text,
                    }]
                },
            },
            over,
        )
        .await;
        let value = match response {
            Some(PromptResponse::Auth {
                answers: Some(ref mut answers),
            }) => {
                if confirm {
                    Some(String::new())
                } else {
                    answers.first_mut().map(std::mem::take)
                }
            }
            _ => None,
        };
        let _ = reply.send(value);
    });
}

impl Runner {
    /// Runs network call `git <HARDENING> <extra> <args>` for `op`, streaming its progress;
    /// stdout is kept up to [`MAX_SMALL_OUTPUT`], stderr's messages (not its progress) in the
    /// output's `stderr`.
    pub(super) async fn network(
        &self,
        op: &mut NetOp,
        extra: &[String],
        args: &[&str],
    ) -> CmdResult<GitOutput> {
        if args.iter().any(|a| a.contains('\0')) {
            return Err(CmdError::invalid("invalid argument"));
        }
        let all: Vec<String> = super::hardening(true, self.trusted())
            .into_iter()
            .chain(extra.iter().cloned())
            .chain(args.iter().map(|s| (*s).to_owned()))
            .collect();
        match self {
            Runner::Local(git) | Runner::Trusted(git) => {
                net_local(git, &all, self.trusted(), op).await
            }
            Runner::Remote(exec) => net_remote(exec.as_ref(), &all, op).await,
        }
    }
}

/// Resolves once the operation is to stop.
async fn stopped(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|s| *s).await;
}

/// Stops git and what it started: ssh, credential helpers and `git-remote-https`.
#[cfg(unix)]
#[allow(clippy::unused_async, reason = "async like the Windows version")]
async fn stop_group(child: &tokio::process::Child) {
    if let Some(pid) = child.id().and_then(|p| i32::try_from(p).ok())
        && let Some(pid) = rustix::process::Pid::from_raw(pid)
    {
        let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::TERM);
    }
}

/// Stops git and what it started: ssh, credential helpers and `git-remote-https` (Windows has
/// no process groups to signal: the processes git started are found and ended).
#[cfg(windows)]
async fn stop_group(child: &tokio::process::Child) {
    if let Some(pid) = child.id() {
        let _ = tokio::task::spawn_blocking(move || proc_tree::kill_tree(pid)).await;
    }
}

#[cfg(not(any(unix, windows)))]
async fn stop_group(_child: &tokio::process::Child) {}

async fn net_local(
    git: &Path,
    args: &[String],
    trusted: bool,
    op: &mut NetOp,
) -> CmdResult<GitOutput> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt as _;

    let mut env = network_env(trusted).await;
    let mut questions = None;
    let mut _registration = None;
    if let Some(app) = &op.asker {
        let (reg, rx) = app.state::<Askpass>().register(app).await?;
        env.extend(reg.env.iter().cloned());
        _registration = Some(reg);
        questions = Some(rx);
    }
    let mut cmd = tokio::process::Command::new(git);
    cmd.args(args)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    cmd.envs(env);
    for (k, v) in super::GIT_ENV {
        // Credential managers that show their own window (Git Credential Manager) may.
        if *k == "GCM_INTERACTIVE" && op.asker.is_some() {
            continue;
        }
        cmd.env(k, v);
    }
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| CmdError::internal(format!("git: {e}")))?;
    let (Some(stdout), Some(mut stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(CmdError::internal("git has no output streams"));
    };
    let events = op.events.clone();
    let mut send = |e: GitNetEvent| {
        let _ = events.send(e);
    };
    let mut parser = ProgressParser::default();
    let out = read_capped(stdout, MAX_SMALL_OUTPUT, false);
    tokio::pin!(out);
    let mut out_done: Option<(Vec<u8>, bool)> = None;
    let mut err_open = true;
    let mut buf = vec![0u8; 16 * 1024];
    let mut last = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    let mut stop = op.stop.clone();
    let failure = loop {
        if !err_open && out_done.is_some() {
            break None;
        }
        tokio::select! {
            n = stderr.read(&mut buf), if err_open => match n {
                Ok(0) | Err(_) => err_open = false,
                Ok(n) => {
                    parser.feed(&buf[..n], &mut send);
                    last = Instant::now();
                }
            },
            o = &mut out, if out_done.is_none() => {
                out_done = Some(o);
                last = Instant::now();
            }
            q = async {
                match questions.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                if let Some(q) = q {
                    answer(op, q);
                }
                last = Instant::now();
            }
            () = stopped(&mut stop) => break Some(CmdError::new(ErrorCode::Cancelled, "stopped")),
            _ = tick.tick() => {
                if last.elapsed() >= NETWORK_IDLE {
                    break Some(CmdError::new(ErrorCode::Timeout, "git stopped answering"));
                }
            }
        }
    };
    if let Some(e) = failure {
        stop_group(&child).await;
        let _ = child.start_kill();
        let _ = child.wait().await;
        return Err(e);
    }
    parser.finish(&mut send);
    let status = child.wait().await.ok();
    let (stdout, cut) = out_done.unwrap_or_default();
    Ok(GitOutput {
        code: status.and_then(|s| s.code()),
        stdout,
        stderr: parser.messages(),
        cut,
    })
}

async fn net_remote(
    exec: &dyn container_engine::exec::Exec,
    args: &[String],
    op: &NetOp,
) -> CmdResult<GitOutput> {
    use container_engine::exec::Event as ShellEvent;
    let script = remote_script(args, None);
    let mut events = exec
        .events(&super::remote_sh::sh_s(), Some(script.as_bytes()))
        .await
        .map_err(crate::net::map_exec)?;
    let ui = op.events.clone();
    let mut send = |e: GitNetEvent| {
        let _ = ui.send(e);
    };
    let mut parser = ProgressParser::default();
    let mut out = GitOutput::default();
    let mut last = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    let mut stop = op.stop.clone();
    loop {
        tokio::select! {
            e = events.next() => match e {
                Some(ShellEvent::Data(d)) => {
                    let room = MAX_SMALL_OUTPUT.saturating_sub(out.stdout.len());
                    out.cut |= d.len() > room;
                    out.stdout.extend_from_slice(&d[..d.len().min(room)]);
                    last = Instant::now();
                }
                Some(ShellEvent::ExtendedData { data, .. }) => {
                    parser.feed(&data, &mut send);
                    last = Instant::now();
                }
                Some(ShellEvent::ExitStatus(c)) => out.code = i32::try_from(c).ok(),
                Some(ShellEvent::Closed) | None => break,
                Some(_) => {}
            },
            () = stopped(&mut stop) => {
                events.kill().await;
                return Err(CmdError::new(ErrorCode::Cancelled, "stopped"));
            }
            _ = tick.tick() => {
                if last.elapsed() >= NETWORK_IDLE {
                    events.kill().await;
                    return Err(CmdError::new(ErrorCode::Timeout, "git stopped answering"));
                }
            }
        }
    }
    parser.finish(&mut send);
    out.stderr = parser.messages();
    if out.stderr.len() > MAX_STDERR {
        out.stderr.drain(..out.stderr.len() - MAX_STDERR);
    }
    Ok(out)
}

// --- What runs ------------------------------------------------------------------------------

/// The transports a network call may use.
pub(super) fn protocols(trusted: bool) -> Vec<String> {
    let mut allowed = vec!["https", "http", "ssh", "file"];
    if trusted {
        allowed.push("git");
    }
    allowed
        .into_iter()
        .flat_map(|p| ["-c".to_owned(), format!("protocol.{p}.allow=always")])
        .collect()
}

/// `git config -z` output (`<key>\n<value>\0`…) as pairs, keys as git prints them (section and
/// name lower case, a subsection such as a URL as written).
fn raw_config_pairs(out: &[u8]) -> Vec<(String, String)> {
    out.split(|&b| b == 0)
        .filter(|r| !r.is_empty())
        .map(|r| {
            let r = text(r);
            match r.split_once('\n') {
                Some((k, v)) => (k.to_owned(), v.to_owned()),
                None => (r, String::new()),
            }
        })
        .collect()
}

/// `-c` options pinning what git starts to reach a remote to the user's own and the system's
/// configuration (`user`: their pairs, system's first), for a repository whose own code must
/// not run.
pub(crate) fn pinned_network_config(user: &[(String, String)]) -> Vec<String> {
    let last = |key: &str| {
        user.iter()
            .rev()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.clone())
    };
    let mut out = Vec::new();
    let mut pin = |k: &str, v: &str| {
        out.push("-c".to_owned());
        out.push(format!("{k}={v}"));
    };
    pin(
        "core.sshCommand",
        &last("core.sshcommand").unwrap_or_else(|| "ssh".to_owned()),
    );
    pin(
        "ssh.variant",
        &last("ssh.variant").unwrap_or_else(|| "auto".to_owned()),
    );
    // Empty: none (`GIT_ASKPASS`, set by Termwire, wins anyway).
    pin("core.askPass", "");
    // An empty helper resets the list; then the user's own helpers, in their order.
    pin("credential.helper", "");
    for (k, v) in user {
        let lower = k.to_ascii_lowercase();
        if lower.starts_with("credential.")
            && lower.ends_with(".helper")
            && !k.contains('=')
            && !v.is_empty()
        {
            pin(k, v);
        }
    }
    for o in [
        "fetch.recurseSubmodules=false",
        "submodule.recurse=false",
        "push.recurseSubmodules=no",
    ] {
        out.push("-c".to_owned());
        out.push(o.to_owned());
    }
    let gpg: Vec<(String, String)> = user
        .iter()
        .filter(|(k, _)| k.to_ascii_lowercase().starts_with("gpg."))
        .map(|(k, v)| (k.to_ascii_lowercase(), v.clone()))
        .collect();
    out.extend(signing_overrides(&gpg));
    out
}

/// The `-c` options of a network call in the repository at `root` (and the extra arguments for
/// `fetch`/`pull` or `push`): the transports, and outside trusted folders what
/// [`pinned_network_config`] pins. Refuses a repository that names a remote helper.
pub(super) async fn network_config(r: &Runner, root: &str) -> CmdResult<Vec<String>> {
    let mut extra = protocols(r.trusted());
    if r.trusted() {
        return Ok(extra);
    }
    let vcs = r
        .git(
            &[],
            &[
                "-C",
                root,
                "config",
                "--local",
                "-z",
                "--get-regexp",
                r"^remote\..*\.vcs$",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !raw_config_pairs(&vcs.stdout).is_empty() {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "the repository names a remote helper (remote.<name>.vcs), which Termwire does \
             not run here: trust the folder or use a terminal",
        ));
    }
    extra.extend(user_pins(r, root).await?);
    Ok(extra)
}

/// [`pinned_network_config`] for the user's own and the system's configuration, as git reads it
/// in folder `dir` (`includeIf "gitdir:…"` sections apply as there).
pub(super) async fn user_pins(r: &Runner, dir: &str) -> CmdResult<Vec<String>> {
    let mut user = Vec::new();
    for scope in ["--system", "--global"] {
        let out = r
            .git(
                &[],
                &[
                    "-C",
                    dir,
                    "config",
                    scope,
                    "--includes",
                    "-z",
                    "--get-regexp",
                    r"^(core\.sshcommand|ssh\.variant|credential\..*\.helper|credential\.helper|gpg\..*)$",
                ],
                MAX_SMALL_OUTPUT,
            )
            .await?;
        user.extend(raw_config_pairs(&out.stdout));
    }
    Ok(pinned_network_config(&user))
}

/// The arguments that pin the programs started for the transfer itself outside trusted
/// folders (`--upload-pack` for fetching, `--receive-pack` for pushing).
pub(super) fn pack_program(r: &Runner, push: bool) -> Option<&'static str> {
    (!r.trusted()).then_some(if push {
        "--receive-pack=git-receive-pack"
    } else {
        "--upload-pack=git-upload-pack"
    })
}

// --- Remotes --------------------------------------------------------------------------------

/// Checks a remote's name: what `git remote add` takes, never an option.
pub(crate) fn check_remote_name(name: &str) -> CmdResult<()> {
    let ok = !name.is_empty()
        && name.len() <= 100
        && !name.starts_with(['-', '.'])
        && !name.ends_with(['.', '/'])
        && !name.contains("..")
        && !name.contains("//")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'));
    if ok {
        Ok(())
    } else {
        Err(CmdError::invalid(
            "a remote name can have letters, digits, '-', '_', '.' and '/'",
        ))
    }
}

/// Checks a remote's URL: https, http, ssh (also `user@host:path`), git or a repository on
/// disk; never a remote helper (`ext::…`) or an option.
pub(crate) fn check_remote_url(url: &str) -> CmdResult<()> {
    let bad = |m: &str| Err(CmdError::invalid(m.to_owned()));
    if url.is_empty() || url.len() > MAX_URL {
        return bad("enter the remote's URL");
    }
    if url.starts_with('-') || url.chars().any(char::is_control) {
        return bad("invalid URL");
    }
    if let Some((scheme, _)) = url.split_once("://") {
        return match scheme.to_ascii_lowercase().as_str() {
            "https" | "http" | "ssh" | "git+ssh" | "ssh+git" | "git" | "file" => Ok(()),
            _ => bad("the URL must start with https://, http://, ssh://, git:// or file://"),
        };
    }
    if url.contains("::") {
        return bad("remote helpers (such as ext::) are not supported");
    }
    Ok(())
}

/// The remotes of the repository at `root`, by name.
pub(crate) async fn remotes(r: &Runner, root: &str) -> CmdResult<Vec<GitRemote>> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "config",
                "-z",
                "--get-regexp",
                r"^remote\..*\.(url|pushurl)$",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    // Exit code 1: no remotes.
    if !out.ok() && out.code != Some(1) {
        return Err(git_error("config", &out));
    }
    Ok(parse_remotes(&out.stdout))
}

/// Parses [`remotes`]' output (names keep their case and dots; the first URL counts).
pub(crate) fn parse_remotes(out: &[u8]) -> Vec<GitRemote> {
    let mut list: Vec<GitRemote> = Vec::new();
    for (k, v) in raw_config_pairs(out) {
        let Some(rest) = k.strip_prefix("remote.") else {
            continue;
        };
        let (name, push) = if let Some(n) = rest.strip_suffix(".pushurl") {
            (n, true)
        } else if let Some(n) = rest.strip_suffix(".url") {
            (n, false)
        } else {
            continue;
        };
        let i = if let Some(i) = list.iter().position(|r| r.name == name) {
            i
        } else {
            list.push(GitRemote {
                name: name.to_owned(),
                url: None,
                push_url: None,
            });
            list.len() - 1
        };
        let slot = if push {
            &mut list[i].push_url
        } else {
            &mut list[i].url
        };
        if slot.is_none() {
            *slot = Some(v);
        }
    }
    list.sort_by(|a, b| a.name.cmp(&b.name));
    list
}

pub(super) async fn need_remote(r: &Runner, root: &str, name: &str) -> CmdResult<()> {
    check_remote_name(name)?;
    if remotes(r, root).await?.iter().any(|x| x.name == name) {
        Ok(())
    } else {
        Err(CmdError::not_found(format!("no remote named {name}")))
    }
}

pub(crate) async fn remote_add(r: &Runner, root: &str, name: &str, url: &str) -> CmdResult<()> {
    check_remote_name(name)?;
    check_remote_url(url)?;
    if remotes(r, root).await?.iter().any(|x| x.name == name) {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            format!("a remote named {name} exists"),
        ));
    }
    let out = r
        .git(
            &[],
            &["-C", root, "remote", "add", "--", name, url],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("remote add", &out));
    }
    Ok(())
}

pub(crate) async fn remote_remove(r: &Runner, root: &str, name: &str) -> CmdResult<()> {
    need_remote(r, root, name).await?;
    let out = r
        .run(
            &[],
            &["-C", root, "remote", "remove", "--", name],
            MAX_SMALL_OUTPUT,
            None,
            true,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("remote remove", &out));
    }
    Ok(())
}

/// Renames remote `from` to `to`: its remote-tracking branches, and the branches that follow
/// them, move along (`git remote rename`).
pub(crate) async fn remote_rename(r: &Runner, root: &str, from: &str, to: &str) -> CmdResult<()> {
    check_remote_name(to)?;
    let names: Vec<String> = remotes(r, root)
        .await?
        .into_iter()
        .map(|x| x.name)
        .collect();
    if !names.iter().any(|n| n == from) {
        return Err(CmdError::not_found(format!("no remote named {from}")));
    }
    if names.iter().any(|n| n == to) {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            format!("a remote named {to} exists"),
        ));
    }
    let out = r
        .run(
            &[],
            &["-C", root, "remote", "rename", "--", from, to],
            MAX_SMALL_OUTPUT,
            None,
            true,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("remote rename", &out));
    }
    Ok(())
}

// --- Fetch, pull, push ----------------------------------------------------------------------

/// The current branch's short name; `None` when `HEAD` is detached.
pub(super) async fn current_branch(r: &Runner, root: &str) -> CmdResult<Option<String>> {
    let out = r
        .git(
            &[],
            &["-C", root, "symbolic-ref", "--short", "-q", "HEAD"],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let name = text(&out.stdout).trim().to_owned();
    Ok((out.ok() && !name.is_empty()).then_some(name))
}

/// One value of the repository's configuration (`None`: not set).
pub(super) async fn config_value(r: &Runner, root: &str, key: &str) -> CmdResult<Option<String>> {
    let out = r
        .git(&[], &["-C", root, "config", "--get", key], MAX_SMALL_OUTPUT)
        .await?;
    let v = text(&out.stdout).trim().to_owned();
    Ok((out.ok() && !v.is_empty()).then_some(v))
}

/// The commit `rev` names; `None` when it names none.
pub(super) async fn rev(r: &Runner, root: &str, rev: &str) -> CmdResult<Option<String>> {
    let out = r
        .git(
            &[],
            &["-C", root, "rev-parse", "-q", "--verify", rev],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let v = text(&out.stdout).trim().to_owned();
    Ok((out.ok() && !v.is_empty()).then_some(v))
}

pub(super) fn no_branch() -> CmdError {
    CmdError::invalid("HEAD is detached: switch to a branch first")
}

fn no_upstream(branch: &str) -> CmdError {
    CmdError::new(
        ErrorCode::NotFound,
        format!("{branch} has no upstream branch: publish it first"),
    )
}

/// Fetches `remote` (all remotes with `None`) into the repository at `root`.
async fn fetch(r: &Runner, root: &str, remote: Option<&str>, op: &mut NetOp) -> CmdResult<()> {
    if let Some(name) = remote {
        need_remote(r, root, name).await?;
    }
    let extra = network_config(r, root).await?;
    let mut args = vec!["-C", root, "fetch", "--progress"];
    args.extend(pack_program(r, false));
    match remote {
        Some(name) => args.extend(["--", name]),
        None => args.push("--all"),
    }
    let out = r.network(op, &extra, &args).await?;
    if !out.ok() {
        return Err(git_error("fetch", &out));
    }
    Ok(())
}

/// The refspecs that fetch pull request `number` from `remote`: its head (GitHub keeps every
/// pull request's commits under `refs/pull/<n>/head`, forks' too) as
/// `refs/remotes/<remote>/pull/<n>`, and with `head`, its branch in the same repository as the
/// remote-tracking branch it is.
pub(crate) fn pull_refspecs(
    remote: &str,
    number: u32,
    head: Option<&str>,
) -> CmdResult<Vec<String>> {
    if number == 0 {
        return Err(CmdError::invalid("not a pull request number"));
    }
    let tracking = format!("{remote}/pull/{number}");
    check_branch_name(&tracking)?;
    let mut specs = vec![format!("+refs/pull/{number}/head:refs/remotes/{tracking}")];
    if let Some(h) = head {
        check_branch_name(h)?;
        check_branch_name(&format!("{remote}/{h}"))?;
        specs.push(format!("+refs/heads/{h}:refs/remotes/{remote}/{h}"));
    }
    Ok(specs)
}

/// Fetches pull request `number` (and its branch `head`, see [`pull_refspecs`]) from `remote`
/// into the repository at `root`.
async fn fetch_pull(
    r: &Runner,
    root: &str,
    remote: &str,
    number: u32,
    head: Option<&str>,
    op: &mut NetOp,
) -> CmdResult<()> {
    need_remote(r, root, remote).await?;
    let specs = pull_refspecs(remote, number, head)?;
    let extra = network_config(r, root).await?;
    let mut args = vec!["-C", root, "fetch", "--progress", "--no-tags"];
    args.extend(pack_program(r, false));
    args.extend(["--", remote]);
    args.extend(specs.iter().map(String::as_str));
    let out = r.network(op, &extra, &args).await?;
    if !out.ok() {
        return Err(git_error("fetch", &out));
    }
    Ok(())
}

/// Whether git refused to merge or rebase because of local changes.
pub(crate) fn blocked_by_changes(stderr: &str) -> bool {
    would_overwrite(stderr)
        || stderr.contains("would be overwritten by merge")
        || stderr.contains("Please commit your changes or stash them")
        || stderr.contains("You have unstaged changes")
        || stderr.contains("Your index contains uncommitted changes")
        || stderr.contains("Please commit or stash them")
}

/// How `git pull` would bring in the upstream: rebase (with `--rebase-merges`) or merge (with
/// the fast-forward option), from the configuration's values of `branch.<name>.rebase` (or
/// `pull.rebase`) and `pull.ff`.
pub(crate) fn pull_args(rebase: Option<&str>, ff: Option<&str>) -> Vec<&'static str> {
    match rebase.map(str::to_ascii_lowercase).as_deref() {
        Some("true" | "yes" | "on" | "1" | "interactive" | "i") => vec!["rebase"],
        Some("merges" | "m") => vec!["rebase", "--rebase-merges"],
        _ => match ff.map(str::to_ascii_lowercase).as_deref() {
            Some("only") => vec!["merge", "--no-edit", "--ff-only"],
            Some("false" | "no" | "off" | "0") => vec!["merge", "--no-edit", "--no-ff"],
            _ => vec!["merge", "--no-edit"],
        },
    }
}

/// Pulls the current branch's upstream into the repository at `root`: fetches its remote, then
/// merges or rebases as `mode` says. With `autostash`, local changes are stashed first and
/// put back after.
async fn pull(
    r: &Runner,
    root: &str,
    mode: GitPullMode,
    autostash: bool,
    op: &mut NetOp,
) -> CmdResult<GitPullResult> {
    let branch = current_branch(r, root).await?.ok_or_else(no_branch)?;
    let remote = config_value(r, root, &format!("branch.{branch}.remote")).await?;
    let merge = config_value(r, root, &format!("branch.{branch}.merge")).await?;
    let (Some(remote), Some(_)) = (remote, merge) else {
        return Err(no_upstream(&branch));
    };
    // A local upstream (`.`) needs no fetch.
    if remote != "." {
        fetch(r, root, Some(&remote), op).await?;
    }
    let before = rev(r, root, "HEAD").await?;
    let cfg = repo_config(r, root).await?;
    if !r.trusted() {
        refuse_merge_drivers(r, root).await?;
        refuse_filtered_checkout(r, root, &cfg.filters, "@{upstream}").await?;
    }
    let mut args: Vec<&str> = vec!["-C", root];
    let how = match mode {
        GitPullMode::Merge => {
            let ff = config_value(r, root, "pull.ff").await?;
            pull_args(None, ff.as_deref())
        }
        GitPullMode::Rebase => vec!["rebase"],
        GitPullMode::Default => {
            let rebase = match config_value(r, root, &format!("branch.{branch}.rebase")).await? {
                Some(v) => Some(v),
                None => config_value(r, root, "pull.rebase").await?,
            };
            let ff = config_value(r, root, "pull.ff").await?;
            pull_args(rebase.as_deref(), ff.as_deref())
        }
    };
    let rebased = how.first() == Some(&"rebase");
    args.extend(how);
    if autostash {
        args.push("--autostash");
    }
    if !rebased {
        // `git rebase` without an upstream takes the branch's upstream (and its fork point),
        // as `git pull --rebase` does.
        args.push("@{upstream}");
    }
    let out = r
        .run(&write_overrides(cfg), &args, MAX_SMALL_OUTPUT, None, true)
        .await?;
    let said = format!("{}\n{}", text(&out.stdout), text(&out.stderr));
    let stash_kept = said.contains("autostash") && said.contains("conflict");
    let conflicts = conflicted(r, root).await?;
    if !out.ok() && conflicts.is_empty() {
        if blocked_by_changes(&said) {
            return Err(CmdError::new(
                ErrorCode::Conflict,
                "your local changes would be overwritten by the pull",
            ));
        }
        return Err(git_error(if rebased { "rebase" } else { "merge" }, &out));
    }
    let after = rev(r, root, "HEAD").await?;
    Ok(GitPullResult {
        updated: before != after,
        conflicts,
        rebased,
        stash_kept,
    })
}

/// The files with conflicts in the repository at `root`.
pub(super) async fn conflicted(r: &Runner, root: &str) -> CmdResult<Vec<String>> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "diff",
                "--name-only",
                "-z",
                "--diff-filter=U",
                "--no-ext-diff",
                "--no-textconv",
            ],
            super::MAX_STATUS_OUTPUT,
        )
        .await?;
    Ok(super::nul_paths(&out.stdout).collect())
}

/// Refuses a repository that sets up merge drivers in its own configuration (programs git
/// would start to merge files).
pub(super) async fn refuse_merge_drivers(r: &Runner, root: &str) -> CmdResult<()> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "config",
                "--local",
                "-z",
                "--get-regexp",
                r"^merge\..*\.(driver|recursive)$",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if raw_config_pairs(&out.stdout).is_empty() {
        Ok(())
    } else {
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "the repository sets up merge drivers (merge.<driver>.driver), which Termwire does \
             not run here: trust the folder or use a terminal",
        ))
    }
}

/// Refuses to push outside trusted folders when the repository has a `pre-push` hook: it would
/// not run (Git LFS uploads its files there).
pub(super) async fn refuse_skipped_pre_push(r: &Runner, root: &str) -> CmdResult<()> {
    if r.trusted() {
        return Ok(());
    }
    let refused = || {
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "the repository has a pre-push hook (Git LFS uses one), which does not run here: \
             trust the folder or push in a terminal",
        ))
    };
    let Some(dir) = hooks_dir(r, root).await? else {
        return Ok(());
    };
    match r {
        Runner::Local(_) | Runner::Trusted(_) => {
            let hooks = tokio::task::spawn_blocking(move || hooks_in(&dir))
                .await
                .unwrap_or_default();
            if hooks.iter().any(|h| h == "pre-push") {
                return refused();
            }
        }
        Runner::Remote(exec) => {
            let path = dir.join("pre-push").to_string_lossy().into_owned();
            let script = format!("test -f {0} && test -x {0}\n", super::sh_quote(&path));
            let out = exec
                .output(
                    &super::remote_sh::sh_s(),
                    container_engine::exec::ExecOptions {
                        max_output: 1024,
                        stdin: Some(script.into_bytes()),
                        timeout: Some(super::REMOTE_TIMEOUT),
                        env: Vec::new(),
                    },
                )
                .await
                .map_err(crate::net::map_exec)?;
            if out.exit_status == Some(0) {
                return refused();
            }
        }
    }
    Ok(())
}

/// What the remote's refusal in push output `stderr` means.
pub(crate) fn push_rejection(stderr: &str) -> Option<GitPushRejection> {
    if stderr.contains("(stale info)") {
        Some(GitPushRejection::Stale)
    } else if stderr.contains("[rejected]")
        && (stderr.contains("(fetch first)") || stderr.contains("(non-fast-forward)"))
    {
        Some(GitPushRejection::Behind)
    } else {
        None
    }
}

/// Pushes the current branch to its upstream (as `git push` does: `push.default`,
/// `remote.pushDefault`…); with `force`, `--force-with-lease`.
async fn push(r: &Runner, root: &str, force: bool, op: &mut NetOp) -> CmdResult<GitPushResult> {
    let branch = current_branch(r, root).await?.ok_or_else(no_branch)?;
    if config_value(r, root, &format!("branch.{branch}.merge"))
        .await?
        .is_none()
    {
        return Err(no_upstream(&branch));
    }
    // Refuses `hook.*` configuration outside trusted folders.
    repo_config(r, root).await?;
    refuse_skipped_pre_push(r, root).await?;
    let extra = network_config(r, root).await?;
    let mut args = vec!["-C", root, "push", "--progress"];
    args.extend(pack_program(r, true));
    if force {
        args.push("--force-with-lease");
    }
    push_out(r, op, &extra, &args).await
}

pub(super) async fn push_out(
    r: &Runner,
    op: &mut NetOp,
    extra: &[String],
    args: &[&str],
) -> CmdResult<GitPushResult> {
    let out = r.network(op, extra, args).await?;
    if out.ok() {
        return Ok(GitPushResult::default());
    }
    match push_rejection(&text(&out.stderr)) {
        Some(why) => Ok(GitPushResult {
            rejected: Some(why),
        }),
        None => Err(git_error("push", &out)),
    }
}

/// Pushes the current branch to `remote` under the same name and makes that its upstream.
async fn publish(r: &Runner, root: &str, remote: &str, op: &mut NetOp) -> CmdResult<GitPushResult> {
    let branch = current_branch(r, root).await?.ok_or_else(no_branch)?;
    check_branch_name(&branch)?;
    need_remote(r, root, remote).await?;
    repo_config(r, root).await?;
    refuse_skipped_pre_push(r, root).await?;
    let extra = network_config(r, root).await?;
    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    let mut args = vec!["-C", root, "push", "--progress", "--set-upstream"];
    args.extend(pack_program(r, true));
    args.extend(["--", remote, &refspec]);
    push_out(r, op, &extra, &args).await
}

// --- Commands -------------------------------------------------------------------------------

/// The remotes of the repository at `root`.
#[tauri::command]
#[specta::specta]
pub async fn git_remotes(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
) -> CmdResult<Vec<GitRemote>> {
    check_path(&root)?;
    remotes(&need_runner(&app, &source, &root).await?, &root).await
}

/// Adds remote `name` with `url` to the repository at `root`.
#[tauri::command]
#[specta::specta]
pub async fn git_remote_add(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    name: String,
    url: String,
) -> CmdResult<()> {
    check_path(&root)?;
    remote_add(
        &need_runner(&app, &source, &root).await?,
        &root,
        &name,
        &url,
    )
    .await
}

/// Removes remote `name` (and its remote-tracking branches) from the repository at `root`.
#[tauri::command]
#[specta::specta]
pub async fn git_remote_remove(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    name: String,
) -> CmdResult<()> {
    check_path(&root)?;
    remote_remove(&need_runner(&app, &source, &root).await?, &root, &name).await
}

/// Renames remote `from` of the repository at `root` to `to`.
#[tauri::command]
#[specta::specta]
pub async fn git_remote_rename(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    from: String,
    to: String,
) -> CmdResult<()> {
    check_path(&root)?;
    remote_rename(&need_runner(&app, &source, &root).await?, &root, &from, &to).await
}

/// Fetches `remote` (every remote with `None`) into the repository at `root`, as operation `op`
/// (to stop it with [`git_stop`]), with its progress on `events`. Unless `interactive`, git
/// fails where it would ask for a password (background fetches).
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn git_fetch(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    remote: Option<String>,
    interactive: bool,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, interactive)?;
    fetch(&r, &root, remote.as_deref(), &mut op).await
}

/// Fetches pull request `number` from `remote` into the repository at `root`, as operation
/// `op`: its head as `<remote>/pull/<number>`, and with `head` (its branch, when it is in the
/// remote's repository) that branch as `<remote>/<head>`.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn git_fetch_pull(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    remote: String,
    number: u32,
    head: Option<String>,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    fetch_pull(&r, &root, &remote, number, head.as_deref(), &mut op).await
}

/// Pulls the current branch's upstream into the repository at `root` (see [`GitPullMode`]),
/// as operation `op`. Local changes in the way fail with code `conflict`; with `autostash` they
/// are stashed first and put back after.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn git_pull(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    mode: GitPullMode,
    autostash: bool,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<GitPullResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    pull(&r, &root, mode, autostash, &mut op).await
}

/// Pushes the current branch of the repository at `root` to its upstream, as operation `op`;
/// with `force`, with `--force-with-lease`. A refusal by the remote is a result, not an error.
#[tauri::command]
#[specta::specta]
pub async fn git_push(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    force: bool,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<GitPushResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    push(&r, &root, force, &mut op).await
}

/// Pushes the current branch of the repository at `root` to `remote` under the same name and
/// makes it the branch's upstream, as operation `op`.
#[tauri::command]
#[specta::specta]
pub async fn git_publish(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    remote: String,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<GitPushResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    publish(&r, &root, &remote, &mut op).await
}

/// Deletes the branch that remote-tracking branch `refname` (`refs/remotes/origin/x`) of the
/// repository at `root` follows, on its remote (`git push <remote> --delete`), as operation
/// `op`.
#[tauri::command]
#[specta::specta]
pub async fn git_remote_branch_delete(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    refname: String,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<GitPushResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    delete_remote_branch(&r, &root, &refname, &mut op).await
}

/// The remote and branch of remote-tracking branch `refname`, given the repository's remote
/// names (which may have `/` in them: the longest that fits).
pub(crate) fn split_remote_branch<'a>(
    refname: &'a str,
    remotes: &[String],
) -> Option<(String, &'a str)> {
    let short = refname.strip_prefix("refs/remotes/")?;
    remotes
        .iter()
        .filter(|r| {
            short.len() > r.len() + 1
                && short.starts_with(r.as_str())
                && short.as_bytes()[r.len()] == b'/'
        })
        .max_by_key(|r| r.len())
        .map(|r| (r.clone(), &short[r.len() + 1..]))
}

async fn delete_remote_branch(
    r: &Runner,
    root: &str,
    refname: &str,
    op: &mut NetOp,
) -> CmdResult<GitPushResult> {
    check_start_point(refname)?;
    let names: Vec<String> = remotes(r, root)
        .await?
        .into_iter()
        .map(|x| x.name)
        .collect();
    let Some((remote, branch)) = split_remote_branch(refname, &names) else {
        return Err(CmdError::not_found(format!(
            "{refname} is not a branch of a remote"
        )));
    };
    if branch == "HEAD" {
        return Err(CmdError::invalid("the remote's HEAD is not a branch"));
    }
    check_branch_name(branch)?;
    // Refuses `hook.*` configuration outside trusted folders.
    repo_config(r, root).await?;
    refuse_skipped_pre_push(r, root).await?;
    let extra = network_config(r, root).await?;
    let target = format!("refs/heads/{branch}");
    let mut args = vec!["-C", root, "push", "--progress"];
    args.extend(pack_program(r, true));
    args.extend([remote.as_str(), "--delete", target.as_str()]);
    push_out(r, op, &extra, &args).await
}

/// Stops network operation `op` (it fails with code `cancelled`); nothing when it is not
/// running.
#[tauri::command]
#[specta::specta]
pub fn git_stop(ops: tauri::State<'_, GitOps>, op: String) {
    if let Some(tx) = ops.running.lock().get(&op) {
        let _ = tx.send(true);
    }
}

/// The events an operation sent (as JSON), in tests.
#[cfg(test)]
pub(super) type Events = std::sync::Arc<Mutex<Vec<String>>>;

/// An operation that never asks, stopped through the returned sender, in tests.
#[cfg(test)]
pub(super) fn detached() -> (NetOp, watch::Sender<bool>, Events) {
    let events: Events = Events::default();
    let sink = events.clone();
    let channel = Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(j) = body {
            sink.lock().push(j);
        }
        Ok(())
    });
    let (tx, rx) = watch::channel(false);
    (
        NetOp {
            events: channel,
            stop: rx,
            asker: None,
            target: "test".to_owned(),
            _running: None,
        },
        tx,
        events,
    )
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::tests::setup;
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn reads_progress_lines() {
        assert_eq!(
            parse_progress("Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s"),
            Some(("Receiving objects".to_owned(), Some(45)))
        );
        assert_eq!(
            parse_progress("remote: Enumerating objects: 5, done."),
            Some(("Enumerating objects".to_owned(), None))
        );
        assert_eq!(
            parse_progress("remote: Counting objects: 100% (5/5), done."),
            Some(("Counting objects".to_owned(), Some(100)))
        );
        assert_eq!(parse_progress("To github.com:ada/site.git"), None);
        assert_eq!(
            parse_progress("fatal: Could not read from remote repository."),
            None
        );
        assert_eq!(
            parse_progress("remote: error: GH013: Repository rule violations"),
            None
        );
        assert_eq!(
            parse_progress(" ! [rejected]        main -> main (fetch first)"),
            None
        );
    }

    #[test]
    fn keeps_messages_and_sends_progress() {
        let mut sent = Vec::new();
        let mut p = ProgressParser::default();
        p.feed(
            b"remote: Counting objects:  50% (1/2)\rremote: Counting objects: 100% (2/2), done.\n\
              To /tmp/remote.git\n ! [rejected]        main -> main (fetch first)\n",
            &mut |e| sent.push(e),
        );
        p.feed(b"error: failed to push some refs", &mut |e| sent.push(e));
        p.finish(&mut |e| sent.push(e));
        assert_eq!(
            sent,
            vec![
                GitNetEvent::Progress {
                    phase: "Counting objects".to_owned(),
                    percent: Some(50)
                },
                GitNetEvent::Progress {
                    phase: "Counting objects".to_owned(),
                    percent: Some(100)
                },
            ]
        );
        let messages = text(&p.messages());
        assert!(messages.starts_with("To /tmp/remote.git\n ! [rejected]"));
        assert!(messages.ends_with("error: failed to push some refs\n"));
        assert_eq!(push_rejection(&messages), Some(GitPushRejection::Behind));
    }

    #[test]
    fn splits_remote_branches() {
        let remotes = vec![
            "origin".to_owned(),
            "team/fork".to_owned(),
            "team".to_owned(),
        ];
        assert_eq!(
            split_remote_branch("refs/remotes/origin/feature/x", &remotes),
            Some(("origin".to_owned(), "feature/x"))
        );
        assert_eq!(
            split_remote_branch("refs/remotes/team/fork/main", &remotes),
            Some(("team/fork".to_owned(), "main"))
        );
        assert_eq!(
            split_remote_branch("refs/remotes/team/main", &remotes),
            Some(("team".to_owned(), "main"))
        );
        assert_eq!(
            split_remote_branch("refs/remotes/other/main", &remotes),
            None
        );
        assert_eq!(split_remote_branch("refs/heads/main", &remotes), None);
        assert_eq!(split_remote_branch("refs/remotes/origin", &remotes), None);
    }

    #[test]
    fn reads_remotes() {
        let out = b"remote.origin.url\ngit@github.com:ada/site.git\0\
                    remote.my.fork.url\nhttps://github.com/me/site.git\0\
                    remote.origin.pushurl\nssh://push.example.com/site.git\0\
                    remote.origin.url\nsecond\0";
        assert_eq!(
            parse_remotes(out),
            vec![
                GitRemote {
                    name: "my.fork".to_owned(),
                    url: Some("https://github.com/me/site.git".to_owned()),
                    push_url: None,
                },
                GitRemote {
                    name: "origin".to_owned(),
                    url: Some("git@github.com:ada/site.git".to_owned()),
                    push_url: Some("ssh://push.example.com/site.git".to_owned()),
                },
            ]
        );
    }

    #[test]
    fn checks_remote_names_and_urls() {
        for ok in ["origin", "upstream", "my-fork", "team/ada", "a.b_c"] {
            assert!(check_remote_name(ok).is_ok(), "{ok}");
        }
        for bad in ["", "-u", ".x", "x.", "a..b", "a b", "a//b", "x/", "ä"] {
            assert!(check_remote_name(bad).is_err(), "{bad}");
        }
        for ok in [
            "https://github.com/ada/site.git",
            "git@github.com:ada/site.git",
            "ssh://git@example.com:2222/site.git",
            "file:///srv/git/site.git",
            "/srv/git/site.git",
            "../site.git",
        ] {
            assert!(check_remote_url(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "--upload-pack=touch x",
            "ext::sh -c touch% x",
            "fd::3",
            "foo://bar",
            "https://a\nb",
        ] {
            assert!(check_remote_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn pulls_as_configured() {
        assert_eq!(pull_args(None, None), ["merge", "--no-edit"]);
        assert_eq!(
            pull_args(Some("false"), Some("only")),
            ["merge", "--no-edit", "--ff-only"]
        );
        assert_eq!(
            pull_args(None, Some("false")),
            ["merge", "--no-edit", "--no-ff"]
        );
        assert_eq!(pull_args(Some("true"), Some("only")), ["rebase"]);
        assert_eq!(pull_args(Some("interactive"), None), ["rebase"]);
        assert_eq!(
            pull_args(Some("merges"), None),
            ["rebase", "--rebase-merges"]
        );
    }

    #[test]
    fn recognizes_refusals() {
        assert!(blocked_by_changes(
            "error: Your local changes to the following files would be overwritten by merge:\n\
             \tf.txt\nPlease commit your changes or stash them before you merge."
        ));
        assert!(blocked_by_changes(
            "error: cannot rebase: You have unstaged changes.\nerror: Please commit or stash them."
        ));
        assert!(!blocked_by_changes(
            "fatal: Not possible to fast-forward, aborting."
        ));
        assert_eq!(
            push_rejection(" ! [rejected]        main -> main (stale info)"),
            Some(GitPushRejection::Stale)
        );
        assert_eq!(
            push_rejection(" ! [rejected]        main -> main (non-fast-forward)"),
            Some(GitPushRejection::Behind)
        );
        assert_eq!(
            push_rejection(" ! [remote rejected] main -> main (pre-receive hook declined)"),
            None
        );
    }

    #[test]
    fn pins_the_users_own_programs() {
        let user = vec![
            (
                "core.sshcommand".to_owned(),
                "ssh -i ~/.ssh/work".to_owned(),
            ),
            ("credential.helper".to_owned(), "osxkeychain".to_owned()),
            (
                "credential.https://github.com.helper".to_owned(),
                "!gh auth git-credential".to_owned(),
            ),
        ];
        let pins = pinned_network_config(&user);
        let pairs: Vec<&str> = pins
            .iter()
            .enumerate()
            .filter(|(i, _)| i % 2 == 1)
            .map(|(_, v)| v.as_str())
            .collect();
        assert!(pins.iter().step_by(2).all(|c| c == "-c"));
        assert!(pairs.contains(&"core.sshCommand=ssh -i ~/.ssh/work"));
        assert!(pairs.contains(&"ssh.variant=auto"));
        assert!(pairs.contains(&"core.askPass="));
        let reset = pairs.iter().position(|p| *p == "credential.helper=");
        let mine = pairs
            .iter()
            .position(|p| *p == "credential.helper=osxkeychain");
        let gh = pairs
            .iter()
            .position(|p| *p == "credential.https://github.com.helper=!gh auth git-credential");
        assert!(reset < mine && mine < gh, "{pairs:?}");
        assert!(pairs.contains(&"gpg.program=gpg"));
        assert!(pairs.contains(&"fetch.recurseSubmodules=false"));
        // Without the user's own: git's defaults.
        let none = pinned_network_config(&[]);
        assert!(none.contains(&"core.sshCommand=ssh".to_owned()));
    }

    struct Remote {
        /// Holds the folders until the test ends; only Unix tests write beside them.
        #[cfg_attr(
            not(unix),
            expect(dead_code, reason = "kept for its drop: the folders go with it")
        )]
        tmp: tempfile::TempDir,
        git: PathBuf,
        bare: PathBuf,
        a: PathBuf,
        b: PathBuf,
    }

    impl Remote {
        /// A bare repository with `main` (`f.txt`: three lines) and two clones of it.
        fn new(git: PathBuf) -> Self {
            let tmp = tempfile::tempdir().expect("tempdir");
            let bare = tmp.path().join("remote.git");
            let a = tmp.path().join("a");
            let b = tmp.path().join("b");
            std::fs::create_dir_all(&bare).expect("mkdir");
            setup(&git, &bare, &["init", "-q", "--bare"]);
            setup(&git, tmp.path(), &["clone", "-q", "remote.git", "a"]);
            std::fs::write(a.join("f.txt"), "one\ntwo\nthree\n").expect("write");
            setup(&git, &a, &["add", "."]);
            setup(&git, &a, &["commit", "-q", "-m", "first"]);
            setup(&git, &a, &["push", "-q", "-u", "origin", "main"]);
            setup(&git, tmp.path(), &["clone", "-q", "remote.git", "b"]);
            for dir in [&a, &b] {
                setup(&git, dir, &["config", "user.name", "t"]);
                setup(&git, dir, &["config", "user.email", "t@example.com"]);
                setup(&git, dir, &["config", "commit.gpgsign", "false"]);
                // Line endings as written: Windows' git converts to CRLF on checkout.
                setup(&git, dir, &["config", "core.autocrlf", "false"]);
            }
            Self {
                tmp,
                git,
                bare,
                a,
                b,
            }
        }

        fn commit(&self, dir: &Path, file: &str, content: &str, message: &str) {
            std::fs::write(dir.join(file), content).expect("write");
            setup(&self.git, dir, &["add", "."]);
            setup(&self.git, dir, &["commit", "-q", "-m", message]);
        }

        fn runner(&self) -> Runner {
            Runner::Local(self.git.clone())
        }
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[tokio::test]
    #[allow(clippy::many_single_char_names)]
    async fn fetches_pulls_and_pushes_a_real_remote() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let t = Remote::new(git);
        let r = t.runner();
        let (a, b) = (s(&t.a), s(&t.b));
        let (mut op, _stop, events) = detached();

        // Push from a, fetch and pull (fast-forward) in b.
        t.commit(&t.a, "f.txt", "one\ntwo\nthree\nfour\n", "four");
        let pushed = push(&r, &a, false, &mut op).await.expect("push");
        assert_eq!(pushed.rejected, None);
        fetch(&r, &b, None, &mut op).await.expect("fetch");
        let st = super::super::status(&r, &b)
            .await
            .expect("status")
            .expect("repo");
        assert_eq!(st.behind, Some(1));
        let pulled = pull(&r, &b, GitPullMode::Default, false, &mut op)
            .await
            .expect("pull");
        assert!(pulled.updated && pulled.conflicts.is_empty() && !pulled.rebased);
        assert_eq!(
            std::fs::read_to_string(t.b.join("f.txt")).expect("read"),
            "one\ntwo\nthree\nfour\n"
        );
        assert!(
            events.lock().iter().any(|e| e.contains("\"progress\"")),
            "progress: {:?}",
            events.lock()
        );

        // b is behind: its push is refused; a rebase brings it up to date, then it pushes.
        t.commit(&t.a, "a.txt", "a\n", "from a");
        push(&r, &a, false, &mut op).await.expect("push a");
        t.commit(&t.b, "b.txt", "b\n", "from b");
        let refused = push(&r, &b, false, &mut op).await.expect("push b");
        assert_eq!(refused.rejected, Some(GitPushRejection::Behind));
        let rebased = pull(&r, &b, GitPullMode::Rebase, false, &mut op)
            .await
            .expect("pull --rebase");
        assert!(rebased.updated && rebased.rebased && rebased.conflicts.is_empty());
        assert!(t.b.join("a.txt").is_file());
        let again = push(&r, &b, false, &mut op).await.expect("push b again");
        assert_eq!(again.rejected, None);

        // Local changes in the way: refused, then stashed and put back.
        pull(&r, &a, GitPullMode::Default, false, &mut op)
            .await
            .expect("pull a");
        t.commit(&t.a, "f.txt", "ONE\ntwo\nthree\nfour\n", "upper");
        push(&r, &a, false, &mut op).await.expect("push upper");
        std::fs::write(t.b.join("f.txt"), "one\ntwo\nthree\nFOUR\n").expect("write");
        let e = pull(&r, &b, GitPullMode::Merge, false, &mut op)
            .await
            .expect_err("local changes");
        assert_eq!(e.code, ErrorCode::Conflict);
        let stashed = pull(&r, &b, GitPullMode::Merge, true, &mut op)
            .await
            .expect("autostash");
        assert!(stashed.updated && !stashed.stash_kept, "{stashed:?}");
        assert_eq!(
            std::fs::read_to_string(t.b.join("f.txt")).expect("read"),
            "ONE\ntwo\nthree\nFOUR\n"
        );
        setup(&t.git, &t.b, &["checkout", "-q", "--", "f.txt"]);

        // A conflict: the merge stops and lists the file.
        t.commit(&t.a, "f.txt", "ONE\nTWO from a\nthree\nfour\n", "a two");
        push(&r, &a, false, &mut op).await.expect("push a two");
        t.commit(&t.b, "f.txt", "ONE\nTWO from b\nthree\nfour\n", "b two");
        let stopped = pull(&r, &b, GitPullMode::Merge, false, &mut op)
            .await
            .expect("conflicting pull");
        assert_eq!(stopped.conflicts, ["f.txt"]);
        setup(&t.git, &t.b, &["merge", "--abort"]);

        // Force push with lease after rewriting history.
        setup(&t.git, &t.b, &["reset", "-q", "--hard", "origin/main"]);
        setup(
            &t.git,
            &t.a,
            &["commit", "-q", "--amend", "-m", "a two, again"],
        );
        let behind = push(&r, &a, false, &mut op).await.expect("push amended");
        assert_eq!(behind.rejected, Some(GitPushRejection::Behind));
        let forced = push(&r, &a, true, &mut op).await.expect("force push");
        assert_eq!(forced.rejected, None);

        // Publishing a new branch.
        setup(&t.git, &t.b, &["checkout", "-q", "-b", "feature"]);
        t.commit(&t.b, "feature.txt", "f\n", "feature");
        let e = push(&r, &b, false, &mut op).await.expect_err("no upstream");
        assert_eq!(e.code, ErrorCode::NotFound);
        assert!(publish(&r, &b, "nowhere", &mut op).await.is_err());
        let published = publish(&r, &b, "origin", &mut op).await.expect("publish");
        assert_eq!(published.rejected, None);
        let upstream = config_value(&r, &b, "branch.feature.merge")
            .await
            .expect("config");
        assert_eq!(upstream.as_deref(), Some("refs/heads/feature"));
        let remote = std::process::Command::new(&t.git)
            .args([
                "--git-dir",
                &s(&t.bare),
                "rev-parse",
                "-q",
                "--verify",
                "refs/heads/feature",
            ])
            .output()
            .expect("git");
        assert!(remote.status.success(), "the remote has the branch");
    }

    #[test]
    fn builds_the_refspecs_of_a_pull_request() {
        assert_eq!(
            pull_refspecs("origin", 7, Some("feature/x")).expect("specs"),
            vec![
                "+refs/pull/7/head:refs/remotes/origin/pull/7".to_owned(),
                "+refs/heads/feature/x:refs/remotes/origin/feature/x".to_owned(),
            ]
        );
        assert_eq!(pull_refspecs("up", 3, None).expect("specs").len(), 1);
        assert!(pull_refspecs("origin", 0, None).is_err());
        assert!(pull_refspecs("or:igin", 7, None).is_err());
        assert!(pull_refspecs("origin", 7, Some("a b")).is_err());
        assert!(pull_refspecs("origin", 7, Some("x:refs/heads/main")).is_err());
    }

    #[tokio::test]
    async fn checks_out_and_follows_a_pull_request() {
        use super::super::branch::{GitFastForward, fast_forward};
        let Some(git) = find_git() else {
            return;
        };
        let t = Remote::new(git.clone());
        let r = t.runner();
        let b = s(&t.b);
        let (mut op, _stop, _) = detached();
        // A pull request from branch `feature` of a: GitHub keeps it as refs/pull/7/head.
        let publish = |t: &Remote| {
            setup(&t.git, &t.a, &["push", "-q", "-f", "origin", "feature"]);
            setup(
                &t.git,
                &t.a,
                &["push", "-q", "-f", "origin", "feature:refs/pull/7/head"],
            );
        };
        setup(&git, &t.a, &["switch", "-q", "-c", "feature"]);
        t.commit(&t.a, "f.txt", "one\ntwo\nthree\nfour\n", "four");
        publish(&t);

        fetch_pull(&r, &b, "origin", 7, Some("feature"), &mut op)
            .await
            .expect("fetch");
        let head = rev(&r, &b, "refs/remotes/origin/pull/7")
            .await
            .expect("rev");
        assert!(head.is_some());
        assert_eq!(
            head,
            rev(&r, &b, "refs/remotes/origin/feature")
                .await
                .expect("rev")
        );
        super::super::switch_branch(&r, &b, "pr/7", Some("refs/remotes/origin/pull/7"), false)
            .await
            .expect("switch");
        assert_eq!(
            std::fs::read_to_string(t.b.join("f.txt")).expect("read"),
            "one\ntwo\nthree\nfour\n"
        );

        // New commits on the pull request: fetched again, the branch moves forward.
        t.commit(&t.a, "f.txt", "one\ntwo\nthree\nfour\nfive\n", "five");
        publish(&t);
        fetch_pull(&r, &b, "origin", 7, None, &mut op)
            .await
            .expect("fetch");
        let target = "refs/remotes/origin/pull/7";
        assert_eq!(
            fast_forward(&r, &b, target).await.expect("ff"),
            GitFastForward::Forwarded
        );
        assert_eq!(
            fast_forward(&r, &b, target).await.expect("ff"),
            GitFastForward::UpToDate
        );

        // Commits of its own here: left as it is.
        t.commit(&t.b, "g.txt", "mine\n", "mine");
        t.commit(&t.a, "f.txt", "six\n", "six");
        publish(&t);
        fetch_pull(&r, &b, "origin", 7, None, &mut op)
            .await
            .expect("fetch");
        assert_eq!(
            fast_forward(&r, &b, target).await.expect("ff"),
            GitFastForward::Diverged
        );
        assert!(t.b.join("g.txt").exists());

        // A pull request GitHub does not have.
        let e = fetch_pull(&r, &b, "origin", 99, None, &mut op)
            .await
            .expect_err("missing");
        assert!(!e.message.is_empty());
    }

    #[tokio::test]
    async fn deletes_branches_on_their_remote() {
        let Some(git) = find_git() else {
            return;
        };
        let t = Remote::new(git.clone());
        setup(&git, &t.a, &["push", "-q", "origin", "main:gone"]);
        setup(&git, &t.a, &["fetch", "-q", "origin"]);
        let r = t.runner();
        let a = s(&t.a);
        let (mut op, _stop, _) = detached();
        let res = delete_remote_branch(&r, &a, "refs/remotes/origin/gone", &mut op)
            .await
            .expect("delete");
        assert_eq!(res.rejected, None);
        let heads = std::process::Command::new(&git)
            .args(["--git-dir", &s(&t.bare), "branch", "--list"])
            .output()
            .expect("git runs");
        let heads = String::from_utf8_lossy(&heads.stdout).into_owned();
        assert!(!heads.contains("gone"), "{heads}");
        let e = delete_remote_branch(&r, &a, "refs/remotes/nowhere/x", &mut op)
            .await
            .expect_err("no remote");
        assert_eq!(e.code, ErrorCode::NotFound);
    }

    #[tokio::test]
    async fn manages_remotes() {
        let Some(git) = find_git() else {
            return;
        };
        let t = Remote::new(git);
        let r = t.runner();
        let a = s(&t.a);
        remote_add(&r, &a, "fork", "https://example.com/fork.git")
            .await
            .expect("add");
        let e = remote_add(&r, &a, "fork", "https://example.com/other.git")
            .await
            .expect_err("exists");
        assert_eq!(e.code, ErrorCode::Conflict);
        assert!(
            remote_add(&r, &a, "evil", "ext::sh -c touch% x")
                .await
                .is_err()
        );
        let names: Vec<String> = remotes(&r, &a)
            .await
            .expect("remotes")
            .into_iter()
            .map(|x| x.name)
            .collect();
        assert_eq!(names, ["fork", "origin"]);
        remote_remove(&r, &a, "fork").await.expect("remove");
        assert!(remote_remove(&r, &a, "fork").await.is_err());
        assert_eq!(remotes(&r, &a).await.expect("remotes").len(), 1);

        // Renamed: the branch that followed it follows it under its new name.
        let upstream = || async {
            let out = r
                .git(
                    &[],
                    &["-C", &a, "rev-parse", "--abbrev-ref", "@{upstream}"],
                    MAX_SMALL_OUTPUT,
                )
                .await
                .expect("rev-parse");
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        let before = upstream().await;
        remote_rename(&r, &a, "origin", "upstream")
            .await
            .expect("rename");
        let names: Vec<String> = remotes(&r, &a)
            .await
            .expect("remotes")
            .into_iter()
            .map(|x| x.name)
            .collect();
        assert_eq!(names, ["upstream"]);
        if let Some(rest) = before.strip_prefix("origin/") {
            assert_eq!(upstream().await, format!("upstream/{rest}"));
        }
        let e = remote_rename(&r, &a, "origin", "other")
            .await
            .expect_err("gone");
        assert_eq!(e.code, ErrorCode::NotFound);
        remote_add(&r, &a, "fork", "https://example.com/fork.git")
            .await
            .expect("add");
        let e = remote_rename(&r, &a, "fork", "upstream")
            .await
            .expect_err("taken");
        assert_eq!(e.code, ErrorCode::Conflict);
        assert!(remote_rename(&r, &a, "fork", "-x").await.is_err());
    }

    #[tokio::test]
    async fn stops_when_asked() {
        let Some(git) = find_git() else {
            return;
        };
        let t = Remote::new(git);
        let (mut op, stop, _) = detached();
        stop.send(true).expect("stop");
        let e = fetch(&t.runner(), &s(&t.b), None, &mut op)
            .await
            .expect_err("stopped");
        assert_eq!(e.code, ErrorCode::Cancelled);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn never_runs_the_repositorys_programs_outside_trusted_folders() {
        let Some(git) = find_git() else {
            return;
        };
        let t = Remote::new(git.clone());
        let b = s(&t.b);
        let marker = |n: &str| t.tmp.path().join(n);
        let touch = |n: &str| format!("touch '{}'", marker(n).display());
        // What a cloned repository could set up to run programs on fetch.
        setup(
            &git,
            &t.b,
            &[
                "config",
                "remote.origin.uploadpack",
                &format!("{}; git-upload-pack", touch("uploadpack")),
            ],
        );
        setup(
            &git,
            &t.b,
            &[
                "config",
                "credential.helper",
                &format!("!{}", touch("helper")),
            ],
        );
        setup(
            &git,
            &t.b,
            &[
                "config",
                "credential.https://example.invalid.helper",
                &format!("!{}", touch("url-helper")),
            ],
        );
        setup(&git, &t.b, &["config", "core.sshCommand", &touch("ssh")]);
        setup(
            &git,
            &t.b,
            &["remote", "add", "ssh", "ssh://example.invalid/x.git"],
        );

        let (mut op, _stop, _) = detached();
        let r = Runner::Local(git.clone());
        fetch(&r, &b, Some("origin"), &mut op).await.expect("fetch");
        let _ = fetch(&r, &b, Some("ssh"), &mut op).await;
        // Credentials: only the user's own helpers answer.
        let mut extra = network_config(&r, &b).await.expect("config");
        extra.extend([
            "-c".to_owned(),
            "credential.helper=!f() { echo password=mine; }; f".to_owned(),
        ]);
        let out = r
            .run(
                &extra,
                &["-C", &b, "credential", "fill"],
                MAX_SMALL_OUTPUT,
                Some("protocol=https\nhost=example.invalid\nusername=ada\n\n"),
                false,
            )
            .await
            .expect("credential fill");
        assert!(text(&out.stdout).contains("password=mine"), "{out:?}");
        for m in ["uploadpack", "helper", "url-helper", "ssh"] {
            assert!(!marker(m).exists(), "{m} ran");
        }

        // A remote helper named by the repository is refused.
        setup(&git, &t.b, &["config", "remote.origin.vcs", "ext"]);
        assert!(fetch(&r, &b, Some("origin"), &mut op).await.is_err());

        // In a trusted folder the repository's setup applies, as in a terminal.
        setup(&git, &t.b, &["config", "--unset", "remote.origin.vcs"]);
        let trusted = Runner::Trusted(git);
        fetch(&trusted, &b, Some("origin"), &mut op)
            .await
            .expect("trusted fetch");
        assert!(marker("uploadpack").exists());
    }
}
