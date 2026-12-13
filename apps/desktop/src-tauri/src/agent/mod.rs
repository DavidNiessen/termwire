// SPDX-License-Identifier: GPL-3.0-or-later
//! AI agent access over the Model Context Protocol.
//!
//! When the user turns it on (Settings → AI agents), the app listens on a local socket that
//! only the current user can open (a `0600` Unix socket in the app data directory, or a
//! local-only named pipe on Windows). AI tools start `termwire mcp`, a stdio MCP server that
//! relays to that socket after presenting a random token stored next to it.
//!
//! Guarantees:
//! * Off by default, local only, no network listener.
//! * Agents never see secrets: passwords, keys and the vault stay in the core.
//! * Every action that changes something (and, by default, every action) needs the user's
//!   approval in the app; grants last at most for one agent connection.
//! * Agents can be limited to selected hosts or to read-only tools, and every call is
//!   recorded in the audit log.
//! * Agents see the files open in the built-in editor under the same rules, and only propose
//!   changes there: the user accepts or rejects each one.
//! * The settings belong to a vault (a device-only settings document, [`SETTINGS_DOC`]):
//!   allowing agents in one vault allows nothing in another. While no vault is unlocked, the
//!   app listens only if some vault on this device allows agents ([`access`]), and agents learn
//!   that the vault is locked.

pub mod access;
pub mod endpoint;
#[cfg(desktop)]
mod listener;
#[cfg(desktop)]
pub mod proxy;
pub mod tools;
#[cfg(windows)]
pub(crate) mod win_security;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, watch};

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::state::OpenVault;

/// Event asking the UI to approve an agent action.
pub const APPROVAL_EVENT: &str = "agent://approval";
/// Event emitted when an approval request is no longer pending (answered elsewhere or timed out).
pub const APPROVAL_DONE_EVENT: &str = "agent://approval-done";
/// Event carrying a new audit entry.
pub const AUDIT_EVENT: &str = "agent://audit";
/// Event asking the UI to open a terminal tab for a host.
pub const OPEN_TERMINAL_EVENT: &str = "agent://open-terminal";
/// Event asking the UI to open a terminal that runs a command (payload: [`RunTerminalRequest`]).
pub const RUN_TERMINAL_EVENT: &str = "agent://run-terminal";
/// Event asking the UI to close the tab or pane of a terminal (payload: its session id).
pub const CLOSE_TERMINAL_EVENT: &str = "agent://close-terminal";
/// Type a command at a terminal's prompt through the UI, which edits the command line itself
/// when commands show as blocks (payload: [`TypeAtPrompt`]).
pub const TYPE_AT_PROMPT_EVENT: &str = "agent://type-at-prompt";

const APPROVAL_TIMEOUT: Duration = Duration::from_mins(5);
const AUDIT_CAPACITY: usize = 500;
/// Approval requests one connection may have open at once.
const MAX_PENDING_PER_CONNECTION: usize = 4;
/// Links a host (or terminal) may open in a row without asking, though allowed to.
const LINK_BURST: f64 = 4.0;
/// Links a second it may open without asking after that (one every 5 seconds).
const LINK_RATE: f64 = 0.2;
/// The device-only vault settings document with the agent settings ([`AgentSettings`]). The
/// core owns it: the UI changes it only through `agent_save_settings`.
pub const SETTINGS_DOC: &str = "agentAccess";

/// When the user is asked before an agent acts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalPolicy {
    /// Ask before every tool call, including reads.
    #[default]
    Always,
    /// Reads (listing hosts, directories, reading files) run without asking.
    ChangesOnly,
}

/// Agent settings of a vault on this device (never synced: granting an agent access is a
/// per-device choice), in its document [`SETTINGS_DOC`].
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentSettings {
    pub enabled: bool,
    pub approval: ApprovalPolicy,
    /// Only offer tools that do not change anything.
    pub read_only: bool,
    /// `true`: every saved SSH host; `false`: only [`AgentSettings::hosts`].
    pub all_hosts: bool,
    pub hosts: Vec<String>,
    /// Mask secrets (tokens, keys, passwords) in terminal text before an agent reads it.
    pub redact_secrets: bool,
    /// `tw run`, `tw send`, … in terminals may ask to control terminals (under the same
    /// approval, read-only and host rules as agents), also while agent access is off.
    pub terminal_control: bool,
    /// `tw open URL` (and `$BROWSER` on servers) may ask to open links in the browser.
    pub open_links: bool,
    /// SSH shells get `$BROWSER` (`termwire-browser`) unless they set it themselves.
    pub set_browser: bool,
    /// Saved hosts whose links open without asking (ids).
    pub link_hosts: Vec<String>,
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            approval: ApprovalPolicy::Always,
            read_only: false,
            all_hosts: true,
            hosts: Vec::new(),
            redact_secrets: true,
            terminal_control: true,
            open_links: true,
            set_browser: true,
            link_hosts: Vec::new(),
        }
    }
}

impl AgentSettings {
    /// What applies while no vault is unlocked: nothing is allowed (agents are told that the
    /// vault is locked).
    #[must_use]
    pub fn locked() -> Self {
        Self {
            enabled: false,
            approval: ApprovalPolicy::Always,
            read_only: true,
            all_hosts: false,
            hosts: Vec::new(),
            redact_secrets: true,
            terminal_control: false,
            open_links: false,
            set_browser: false,
            link_hosts: Vec::new(),
        }
    }
}

/// An agent connected right now.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentClient {
    pub id: String,
    pub name: String,
    pub connected_at: f64,
}

/// What a client needs to be configured.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentClientConfig {
    /// "claude-code", "claude-desktop", "cursor", "vscode", "generic".
    pub client: String,
    /// "shell" (a command to run) or "json" (a config file snippet).
    pub kind: String,
    /// Where the snippet goes, if it is a file.
    pub location: Option<String>,
    pub text: String,
}

/// Agent settings and live state for the UI.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub supported: bool,
    pub settings: AgentSettings,
    pub listening: bool,
    pub error: Option<String>,
    pub clients: Vec<AgentClient>,
    /// Command that starts the MCP server (`<exe> mcp`).
    pub command: String,
    pub configs: Vec<AgentClientConfig>,
}

/// An action waiting for the user's decision.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentApprovalRequest {
    pub id: String,
    pub client: String,
    pub tool: String,
    pub title: String,
    pub host: Option<String>,
    /// What exactly will happen (command, path, content preview).
    pub details: String,
    pub destructive: bool,
    /// Asked by `tw` in a terminal (not by an agent): that terminal.
    pub origin: Option<ApprovalOrigin>,
    /// Links to open in the browser (`tw open URL`, `$BROWSER`): the dialog shows them.
    pub link: Option<LinkApproval>,
}

/// Links a terminal asks to open (see [`AgentApprovalRequest::link`]).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkApproval {
    pub links: Vec<LinkView>,
    /// The terminal runs elsewhere (a server): `localhost` there is not this device.
    pub remote: bool,
    /// They come from a saved host, whose links may open without asking from now on
    /// ([`AgentDecision::AllowAlways`]).
    pub can_always: bool,
}

/// One link, as checked by [`term_intel::link::parse_link`].
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkView {
    /// What the browser opens (ASCII; international host names in punycode).
    pub url: String,
    /// The host (with its port) or a mail link's recipients.
    pub site: String,
    /// `http`, `https` or `mailto`.
    pub scheme: String,
    /// The host name has international characters (shown in punycode).
    pub idn: bool,
    /// The host is `localhost` or a loopback address.
    pub loopback: bool,
}

/// The terminal a `tw` request came from.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalOrigin {
    /// The terminal's session id, for the UI to name it by its tab.
    pub session_id: String,
    /// The terminal's label (its tab).
    pub terminal: String,
    /// Where it runs: a host's label, `None` for this computer.
    pub host: Option<String>,
}

/// Asks the UI to open a terminal for `tw run` or `run_in_terminal` (see
/// [`RUN_TERMINAL_EVENT`]). The UI opens the session with `request_id` in its request, or
/// reports that it could not (`agent_run_terminal_failed`).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunTerminalRequest {
    pub request_id: String,
    /// Open it like this terminal (its session id): the same host, or a local shell with the
    /// same profile.
    pub anchor: Option<String>,
    /// Without an anchor: a saved host (else a local shell).
    pub host_id: Option<String>,
    /// `right`, `left`, `up` or `down` of the anchor; `None`: a new tab.
    pub split: Option<String>,
    /// The tab's title.
    pub label: Option<String>,
    /// A local shell's start folder.
    pub cwd: Option<String>,
    /// Show the new terminal (and give it the keyboard).
    pub focus: bool,
}

/// Text for the UI to type at a terminal's prompt, as if typed there (see
/// [`TYPE_AT_PROMPT_EVENT`]).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TypeAtPrompt {
    pub session_id: String,
    pub text: String,
    /// Run it (Enter).
    pub run: bool,
}

/// The user's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AgentDecision {
    Deny,
    AllowOnce,
    /// Allow this tool on this host until the agent disconnects.
    AllowSession,
    /// Links only: open links of this saved host without asking from now on (kept in the
    /// settings). Taken as [`AgentDecision::AllowOnce`] for anything else.
    AllowAlways,
}

/// How a call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AuditOutcome {
    Ok,
    Error,
    Denied,
}

/// One recorded agent action.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: String,
    pub at: f64,
    pub client: String,
    pub tool: String,
    pub host: Option<String>,
    pub summary: String,
    pub outcome: AuditOutcome,
    pub message: Option<String>,
}

/// Shared agent state (managed by Tauri).
pub struct AgentState {
    data_dir: PathBuf,
    /// The app's vault slot ([`crate::state::AppState::vault`]), where the settings are kept.
    vault: Arc<Mutex<Option<OpenVault>>>,
    /// The settings of the unlocked vault; `None` while no vault is unlocked.
    settings: Mutex<Option<AgentSettings>>,
    audit: Mutex<VecDeque<AuditEntry>>,
    /// Open approval requests by id, with the connection that asked.
    pending: Mutex<HashMap<String, (u64, oneshot::Sender<AgentDecision>)>>,
    /// `(connection, tool, host id)` allowed for the rest of a connection (connection 0:
    /// every terminal, until the vault locks; links of a host).
    grants: Mutex<HashSet<(u64, String, String)>>,
    /// Links opened without asking, by host or terminal: tokens left and when last counted.
    link_tokens: Mutex<HashMap<String, (f64, Instant)>>,
    /// Requests to the editor waiting for its answer (see `tools::editor`).
    editor: tools::editor::OpenRequests,
    /// `(connection, file)` an agent read from the editor (it may then propose edits to it).
    editor_reads: Mutex<HashSet<(u64, String)>>,
    clients: Mutex<HashMap<u64, AgentClient>>,
    /// Terminals being opened for `run_in_terminal`, by request id.
    opening: Mutex<HashMap<String, Opening>>,
    /// Terminals opened by `run_in_terminal`, by session id.
    runs: Mutex<HashMap<String, RunState>>,
    /// Bumped to drop every connection (disable, token rotation).
    epoch: watch::Sender<u64>,
    #[cfg_attr(mobile, allow(dead_code))]
    next_connection: AtomicU64,
    listener: Mutex<ListenerState>,
}

/// A terminal the UI is opening for `run_in_terminal`.
struct Opening {
    tx: oneshot::Sender<Result<String, String>>,
    label: Option<String>,
}

/// A terminal opened by `run_in_terminal`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RunState {
    /// The connection that opened it (it may close it without asking).
    pub opened_by: u64,
    /// The block its command runs as, once it was typed.
    pub block: Option<u64>,
}

#[derive(Default)]
struct ListenerState {
    task: Option<tauri::async_runtime::JoinHandle<()>>,
    error: Option<String>,
}

impl std::fmt::Debug for AgentState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AgentState").finish_non_exhaustive()
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

impl AgentState {
    /// The agent state of an app whose data directory is `data_dir` and whose vault slot is
    /// `vault`. Settings are read once a vault is unlocked ([`vault_opened`]).
    pub fn new(data_dir: &Path, vault: Arc<Mutex<Option<OpenVault>>>) -> Self {
        Self {
            data_dir: data_dir.to_owned(),
            vault,
            settings: Mutex::new(None),
            audit: Mutex::default(),
            pending: Mutex::default(),
            grants: Mutex::default(),
            link_tokens: Mutex::default(),
            editor: Mutex::default(),
            editor_reads: Mutex::default(),
            clients: Mutex::default(),
            opening: Mutex::default(),
            runs: Mutex::default(),
            epoch: watch::Sender::new(0),
            next_connection: AtomicU64::new(1),
            listener: Mutex::default(),
        }
    }

    /// The settings of the unlocked vault ([`AgentSettings::locked`] while none is).
    pub fn settings(&self) -> AgentSettings {
        self.settings
            .lock()
            .clone()
            .unwrap_or_else(AgentSettings::locked)
    }

    /// Runs `f` with the unlocked vault.
    fn with_vault<T>(&self, f: impl FnOnce(&mut vault::Vault) -> CmdResult<T>) -> CmdResult<T> {
        let mut guard = self.vault.lock();
        let open = guard
            .as_mut()
            .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "no vault is open"))?;
        if open.vault.is_locked() {
            return Err(CmdError::new(ErrorCode::Locked, "the vault is locked"));
        }
        f(&mut open.vault)
    }

    /// Saves `s` as the settings of the unlocked vault, and whether it allows agents for
    /// this device ([`access`]).
    fn save_settings(&self, s: &AgentSettings) -> CmdResult<()> {
        let value = serde_json::to_value(s).map_err(|e| CmdError::internal(e.to_string()))?;
        let id = self.with_vault(|v| {
            v.put_settings(SETTINGS_DOC, &value, true)?;
            Ok(v.vault_id())
        })?;
        access::set_allowed(&self.data_dir, id, s.enabled)
            .map_err(|e| CmdError::internal(e.to_string()))
    }

    /// Reads the settings of the vault that was just unlocked. A vault without any takes
    /// over those an older version kept for the whole device, if they can be its own
    /// (`adopt_legacy`, see [`access::adopt_legacy`]).
    fn load_settings(&self, adopt_legacy: bool) -> CmdResult<AgentSettings> {
        let (id, adopted) = self.with_vault(|v| {
            if let Some(doc) = v.get_device_settings(SETTINGS_DOC)? {
                return Ok((v.vault_id(), Ok(crate::prefs::parse(Some(doc)))));
            }
            let legacy = access::read_legacy(&self.data_dir).filter(|_| adopt_legacy);
            let adopted = legacy.and_then(|legacy| {
                let hosts = v.list::<core_model::Host>().ok()?;
                let hosts: HashSet<String> = hosts.iter().map(|h| h.id.to_string()).collect();
                access::adopt_legacy(&legacy, &hosts)
            });
            if let Some(s) = &adopted {
                let value =
                    serde_json::to_value(s).map_err(|e| CmdError::internal(e.to_string()))?;
                v.put_settings(SETTINGS_DOC, &value, true)?;
            }
            Ok((v.vault_id(), Err(adopted)))
        })?;
        let settings = match adopted {
            Ok(saved) => saved,
            Err(None) => AgentSettings::default(),
            Err(Some(adopted)) => {
                // Recorded for the device before the old file goes, so that `termwire mcp`
                // never finds neither.
                access::set_allowed(&self.data_dir, id, adopted.enabled)
                    .and_then(|()| access::remove_legacy(&self.data_dir))
                    .map_err(|e| CmdError::internal(e.to_string()))?;
                log::info!("moved the agent settings of this device into the unlocked vault");
                adopted
            }
        };
        // Kept in step with the document (an older version, or a failed write, may have
        // left the device record behind).
        if let Err(e) = access::set_allowed(&self.data_dir, id, settings.enabled) {
            log::warn!("could not record agent access for this device: {e}");
        }
        Ok(settings)
    }

    /// Drops every agent connection and pending request.
    pub fn disconnect_all(&self) {
        self.epoch.send_modify(|e| *e += 1);
        self.on_vault_locked();
    }

    /// Forgets "allow for this session" grants and denies every open approval request: what
    /// was asked before the lock must not run after the next unlock.
    pub fn on_vault_locked(&self) {
        self.grants.lock().clear();
        self.link_tokens.lock().clear();
        self.deny_pending();
        // Terminals being opened for commands: their sessions close with the lock.
        self.opening.lock().clear();
        // The editor forgets its documents: drop what agents asked of it.
        self.editor.lock().clear();
        self.editor_reads.lock().clear();
    }

    /// Denies every open approval request (each waiting call then cleans up after itself).
    fn deny_pending(&self) {
        for (_, (_, tx)) in self.pending.lock().drain() {
            let _ = tx.send(AgentDecision::Deny);
        }
    }

    /// A new connection id (an agent connection, or `tw` in one terminal).
    pub(crate) fn connection_id(&self) -> u64 {
        self.next_connection.fetch_add(1, Ordering::Relaxed)
    }

    pub fn audit_log(&self) -> Vec<AuditEntry> {
        self.audit.lock().iter().rev().cloned().collect()
    }

    fn record(&self, app: &AppHandle, entry: AuditEntry) {
        log::info!(
            "agent {} called {} on {:?}: {:?}",
            entry.client,
            entry.tool,
            entry.host,
            entry.outcome
        );
        {
            let mut a = self.audit.lock();
            if a.len() == AUDIT_CAPACITY {
                a.pop_front();
            }
            a.push_back(entry.clone());
        }
        let _ = app.emit(AUDIT_EVENT, entry);
    }

    pub fn respond(&self, id: &str, decision: AgentDecision) -> bool {
        self.pending
            .lock()
            .remove(id)
            .is_some_and(|(_, tx)| tx.send(decision).is_ok())
    }

    /// Registers an approval request of `connection`, unless it already has the most open.
    fn add_pending(&self, connection: u64) -> Option<(String, oneshot::Receiver<AgentDecision>)> {
        let mut pending = self.pending.lock();
        let open = pending.values().filter(|(c, _)| *c == connection).count();
        if open >= MAX_PENDING_PER_CONNECTION {
            return None;
        }
        let id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = oneshot::channel();
        pending.insert(id.clone(), (connection, tx));
        Some((id, rx))
    }

    /// Asks the user; resolves to `Ok(false)` when denied, timed out or disconnected, and to
    /// an error when the connection already waits for too many answers.
    async fn approve(
        &self,
        app: &AppHandle,
        connection: u64,
        request: AgentApprovalRequest,
        host_id: Option<&str>,
    ) -> Result<bool, &'static str> {
        let grant = (
            connection,
            request.tool.clone(),
            host_id.unwrap_or_default().to_owned(),
        );
        if self.granted(&grant) {
            return Ok(true);
        }
        Ok(match self.ask(app, connection, request).await? {
            AgentDecision::AllowOnce | AgentDecision::AllowAlways => true,
            AgentDecision::AllowSession => {
                self.grants.lock().insert(grant);
                true
            }
            AgentDecision::Deny => false,
        })
    }

    /// Whether `grant` (`(connection, tool, scope)`) was given ("Allow for this session").
    pub(crate) fn granted(&self, grant: &(u64, String, String)) -> bool {
        self.grants.lock().contains(grant)
    }

    pub(crate) fn grant(&self, grant: (u64, String, String)) {
        self.grants.lock().insert(grant);
    }

    /// Takes `n` links from what scope `scope` may open without asking; `false` (nothing
    /// taken) when it opened too many lately (see [`LINK_BURST`], [`LINK_RATE`]).
    pub(crate) fn take_links(&self, scope: &str, n: usize) -> bool {
        let mut tokens = self.link_tokens.lock();
        let now = Instant::now();
        // Scopes that are full again need no entry.
        tokens.retain(|_, (t, at)| {
            *t + now.duration_since(*at).as_secs_f64() * LINK_RATE < LINK_BURST
        });
        let (t, at) = tokens.entry(scope.to_owned()).or_insert((LINK_BURST, now));
        *t = (*t + now.duration_since(*at).as_secs_f64() * LINK_RATE).min(LINK_BURST);
        *at = now;
        let n = n as f64;
        if *t < n {
            return false;
        }
        *t -= n;
        true
    }

    /// Links of saved host `host_id` open without asking from now on.
    pub(crate) fn allow_links_always(&self, host_id: &str) -> CmdResult<()> {
        let mut settings = self.settings();
        if settings.link_hosts.iter().any(|h| h == host_id) {
            return Ok(());
        }
        settings.link_hosts.push(host_id.to_owned());
        self.save_settings(&settings)?;
        if let Some(s) = self.settings.lock().as_mut() {
            s.link_hosts = settings.link_hosts;
        }
        Ok(())
    }

    /// Shows `request` and waits for the answer: [`AgentDecision::Deny`] when timed out or
    /// cancelled, an error when the connection already waits for too many answers.
    pub(crate) async fn ask(
        &self,
        app: &AppHandle,
        connection: u64,
        mut request: AgentApprovalRequest,
    ) -> Result<AgentDecision, &'static str> {
        let Some((id, rx)) = self.add_pending(connection) else {
            return Err(
                "Too many actions are waiting for the user's approval. Wait for an answer \
                 before asking again.",
            );
        };
        request.id.clone_from(&id);
        // Removes the request and closes its dialog however this call ends, also when the
        // agent cancels it (the task is then dropped while waiting).
        let _done = PendingGuard {
            state: self,
            app,
            id: &id,
        };
        let _ = app.emit(APPROVAL_EVENT, request);
        #[cfg(desktop)]
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));
        }
        let decision = tokio::time::timeout(APPROVAL_TIMEOUT, rx).await;
        Ok(match decision {
            Ok(Ok(d)) => d,
            _ => AgentDecision::Deny,
        })
    }

    #[cfg_attr(mobile, allow(dead_code))]
    fn connected(&self, id: u64, name: String) {
        self.clients.lock().insert(
            id,
            AgentClient {
                id: id.to_string(),
                name,
                connected_at: now_ms(),
            },
        );
    }

    fn connected_name(&self, id: u64, name: &str) {
        if let Some(c) = self.clients.lock().get_mut(&id)
            && c.name != name
        {
            name.clone_into(&mut c.name);
        }
    }

    /// Waits for the UI to open the terminal of request `request_id` (see
    /// [`RunTerminalRequest`]); resolves to its session id.
    pub(crate) fn expect_terminal(
        &self,
        request_id: &str,
        label: Option<String>,
    ) -> oneshot::Receiver<Result<String, String>> {
        let (tx, rx) = oneshot::channel();
        let mut opening = self.opening.lock();
        // Requests the UI never answered (closed while opening) go after a while; keep few.
        opening.retain(|_, o| !o.tx.is_closed());
        opening.insert(request_id.to_owned(), Opening { tx, label });
        rx
    }

    /// Whether the terminal of request `request_id` is still expected, and the label it gets.
    pub fn opening_label(&self, request_id: &str) -> (bool, Option<String>) {
        self.opening
            .lock()
            .get(request_id)
            .map_or((false, None), |o| (true, o.label.clone()))
    }

    /// The UI opened (session id) or could not open (message) the terminal of `request_id`.
    pub fn terminal_opened(&self, request_id: &str, result: Result<String, String>) {
        if let Some(o) = self.opening.lock().remove(request_id) {
            let _ = o.tx.send(result);
        }
    }

    pub(crate) fn run_started(&self, session: &str, run: RunState) {
        self.runs.lock().insert(session.to_owned(), run);
    }

    pub(crate) fn run(&self, session: &str) -> Option<RunState> {
        self.runs.lock().get(session).copied()
    }

    /// A terminal session ended.
    pub fn session_ended(&self, session: &str) {
        self.runs.lock().remove(session);
    }

    /// Forgets the grants of connection `id` (an agent that disconnected, or the terminal `tw`
    /// asked from that closed).
    pub(crate) fn disconnected(&self, id: u64) {
        self.clients.lock().remove(&id);
        self.grants.lock().retain(|g| g.0 != id);
        self.editor_reads.lock().retain(|r| r.0 != id);
    }
}

/// Forgets an approval request and tells the UI it is no longer open.
struct PendingGuard<'a> {
    state: &'a AgentState,
    app: &'a AppHandle,
    id: &'a str,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        self.state.pending.lock().remove(self.id);
        let _ = self.app.emit(APPROVAL_DONE_EVENT, self.id);
    }
}

/// Applies new settings to the unlocked vault: saves them and starts or stops the listener.
pub fn update_settings(app: &AppHandle, settings: AgentSettings) -> CmdResult<()> {
    let state = app.state::<Arc<AgentState>>();
    let was_enabled = state.settings().enabled;
    state.save_settings(&settings)?;
    *state.settings.lock() = Some(settings.clone());
    if was_enabled && !settings.enabled {
        stop(app);
    } else if settings.enabled {
        start(app);
    }
    Ok(())
}

/// A vault was unlocked (or created, imported or paired: `adopt_legacy` is `false` for a new
/// vault, which cannot be where the settings of an older version belong): its settings apply
/// from now on, and the listener runs only if it allows agents.
pub fn vault_opened(app: &AppHandle, adopt_legacy: bool) {
    let state = app.state::<Arc<AgentState>>();
    let settings = state.load_settings(adopt_legacy).unwrap_or_else(|e| {
        log::warn!("could not read the agent settings of the vault: {e}");
        AgentSettings::default()
    });
    let enabled = settings.enabled;
    *state.settings.lock() = Some(settings);
    if enabled {
        start(app);
    } else if is_listening(&state) {
        stop(app);
    }
}

/// The vault was locked (or closed): nothing it allowed stays allowed. The listener keeps
/// running (to tell agents that the vault is locked) only if some vault on this device allows
/// agents.
pub fn vault_locked(app: &AppHandle) {
    let state = app.state::<Arc<AgentState>>();
    *state.settings.lock() = None;
    state.on_vault_locked();
    if access::allowed_anywhere(&state.data_dir) {
        start(app);
    } else if is_listening(&state) {
        stop(app);
    }
}

/// Vault `id` is gone from this device (deleted, or given a new id by a key rotation): the
/// device no longer counts it as allowing agents.
pub fn forget_vault(app: &AppHandle, id: uuid::Uuid) {
    let state = app.state::<Arc<AgentState>>();
    if let Err(e) = access::set_allowed(&state.data_dir, id, false) {
        log::warn!("could not forget agent access of a deleted vault: {e}");
    }
    if state.settings.lock().is_none() && !access::allowed_anywhere(&state.data_dir) {
        stop(app);
    }
}

/// Whether the app should listen: the unlocked vault allows agents or, while none is
/// unlocked, some vault on this device does.
fn should_listen(state: &AgentState) -> bool {
    match &*state.settings.lock() {
        Some(s) => s.enabled,
        None => access::allowed_anywhere(&state.data_dir),
    }
}

fn is_listening(state: &AgentState) -> bool {
    state
        .listener
        .lock()
        .task
        .as_ref()
        .is_some_and(|t| !t.inner().is_finished())
}

/// Starts listening if agent access is allowed (see [`should_listen`]; idempotent).
pub fn start(app: &AppHandle) {
    #[cfg(desktop)]
    {
        let state = app.state::<Arc<AgentState>>().inner().clone();
        if !should_listen(&state) {
            return;
        }
        let mut l = state.listener.lock();
        if l.task.as_ref().is_some_and(|t| !t.inner().is_finished()) {
            return;
        }
        l.error = None;
        l.task = Some(listener::spawn(app.clone(), state.clone()));
    }
    #[cfg(not(desktop))]
    let _ = app;
}

/// Stops listening and drops every connection.
pub fn stop(app: &AppHandle) {
    let state = app.state::<Arc<AgentState>>();
    if let Some(t) = state.listener.lock().task.take() {
        t.abort();
    }
    state.disconnect_all();
    #[cfg(unix)]
    let _ = std::fs::remove_file(endpoint::socket_path(&state.data_dir));
}

/// Replaces the access token, disconnecting every agent.
pub fn rotate_token(app: &AppHandle) -> CmdResult<()> {
    let state = app.state::<Arc<AgentState>>();
    endpoint::create_token(&state.data_dir).map_err(|e| CmdError::internal(e.to_string()))?;
    state.disconnect_all();
    Ok(())
}

/// The UI snapshot.
pub fn status(app: &AppHandle) -> AgentStatus {
    let state = app.state::<Arc<AgentState>>();
    let command =
        std::env::current_exe().map_or_else(|_| "termwire".to_owned(), |p| p.display().to_string());
    let listening = is_listening(&state);
    let error = state.listener.lock().error.clone();
    let mut clients: Vec<_> = state.clients.lock().values().cloned().collect();
    clients.sort_by(|a, b| a.connected_at.total_cmp(&b.connected_at));
    AgentStatus {
        supported: cfg!(desktop),
        settings: state.settings(),
        listening,
        error,
        clients,
        configs: endpoint::client_configs(&command),
        command,
    }
}

#[cfg_attr(mobile, allow(dead_code))]
fn set_listener_error(state: &AgentState, error: String) {
    log::warn!("agent listener: {error}");
    state.listener.lock().error = Some(error);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_approvals_are_capped_per_connection_and_denied_on_lock() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let state = AgentState::new(dir.path(), Arc::default());
        let mut waiting: Vec<_> = (0..MAX_PENDING_PER_CONNECTION)
            .map(|_| state.add_pending(1).map(|(_, rx)| rx))
            .collect::<Option<_>>()
            .unwrap_or_else(|| panic!("below the cap"));
        assert!(state.add_pending(1).is_none());
        // Other connections have their own allowance.
        let (other_id, mut other) = state.add_pending(2).unwrap_or_else(|| panic!("cap"));
        assert!(state.respond(&other_id, AgentDecision::AllowOnce));
        assert_eq!(other.try_recv().ok(), Some(AgentDecision::AllowOnce));

        state
            .grants
            .lock()
            .insert((1, "run_command".into(), "h".into()));
        state.on_vault_locked();
        assert!(state.grants.lock().is_empty());
        assert!(state.pending.lock().is_empty());
        for rx in &mut waiting {
            assert_eq!(rx.try_recv().ok(), Some(AgentDecision::Deny));
        }
        assert!(state.add_pending(1).is_some());
    }

    #[test]
    fn links_open_without_asking_at_a_bounded_rate() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let state = AgentState::new(dir.path(), Arc::default());
        assert!(state.take_links("h", 3));
        assert!(state.take_links("h", 1));
        // The burst is used up: the next asks first.
        assert!(!state.take_links("h", 1));
        // Others have their own.
        assert!(state.take_links("other", 4));
        assert!(!state.take_links("x", 5));
        state.on_vault_locked();
        assert!(state.take_links("h", 4));
    }

    /// A vault slot holding a new unlocked vault, and the vault's id.
    fn unlocked_vault(dir: &Path, name: &str) -> (Arc<Mutex<Option<OpenVault>>>, uuid::Uuid) {
        // A random password per run (not a hard-coded credential).
        let password = uuid::Uuid::new_v4().simple().to_string();
        let vault = vault::Vault::create(
            dir.join(format!("{name}.vault")),
            &vault::CreateOptions::with_password(
                password.as_bytes(),
                vault::KdfParams::insecure_for_tests(),
            ),
        )
        .unwrap_or_else(|e| panic!("{e}"));
        let id = vault.vault_id();
        let open = OpenVault {
            name: name.to_owned(),
            vault,
        };
        (Arc::new(Mutex::new(Some(open))), id)
    }

    fn add_host(slot: &Mutex<Option<OpenVault>>, label: &str) -> String {
        let host = core_model::Host::new(label, "example.com");
        let mut guard = slot.lock();
        let open = guard.as_mut().unwrap_or_else(|| panic!("open"));
        open.vault.put(&host).unwrap_or_else(|e| panic!("{e}"));
        host.id.to_string()
    }

    /// The state after vault `slot` was unlocked (what [`vault_opened`] does, without the
    /// listener).
    fn opened(dir: &Path, slot: &Arc<Mutex<Option<OpenVault>>>, adopt: bool) -> AgentState {
        let state = AgentState::new(dir, slot.clone());
        let settings = state
            .load_settings(adopt)
            .unwrap_or_else(|e| panic!("{e:?}"));
        *state.settings.lock() = Some(settings);
        state
    }

    fn write_legacy(dir: &Path, s: &AgentSettings) {
        let bytes = serde_json::to_vec(s).unwrap_or_else(|e| panic!("{e}"));
        std::fs::write(dir.join(access::LEGACY_FILE), bytes).unwrap_or_else(|e| panic!("{e}"));
    }

    #[test]
    fn nothing_is_allowed_while_no_vault_is_unlocked() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let state = AgentState::new(dir.path(), Arc::default());
        let s = state.settings();
        assert!(!s.enabled && s.read_only && !s.all_hosts);
        assert!(!s.terminal_control && !s.open_links && !s.set_browser);
        assert!(state.allow_links_always("h").is_err());
        assert!(state.save_settings(&AgentSettings::default()).is_err());
    }

    #[test]
    fn hosts_allowed_to_open_links_are_kept() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let (slot, _) = unlocked_vault(dir.path(), "a");
        let state = opened(dir.path(), &slot, true);
        assert!(state.settings().open_links && state.settings().set_browser);
        state
            .allow_links_always("host-1")
            .unwrap_or_else(|e| panic!("{e:?}"));
        state
            .allow_links_always("host-1")
            .unwrap_or_else(|e| panic!("{e:?}"));
        assert_eq!(state.settings().link_hosts, ["host-1"]);
        // Saved in the vault: read again after the next unlock.
        assert_eq!(
            opened(dir.path(), &slot, true).settings().link_hosts,
            ["host-1"]
        );
    }

    #[test]
    fn each_vault_has_its_own_agent_settings() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let (a, _) = unlocked_vault(dir.path(), "a");
        let (b, _) = unlocked_vault(dir.path(), "b");
        let state = opened(dir.path(), &a, true);
        state
            .save_settings(&AgentSettings {
                enabled: true,
                ..AgentSettings::default()
            })
            .unwrap_or_else(|e| panic!("{e:?}"));
        assert!(opened(dir.path(), &a, true).settings().enabled);
        // Another vault on the device allows nothing.
        assert!(!opened(dir.path(), &b, true).settings().enabled);
        // Before unlocking, the device knows only that some vault allows agents.
        assert!(access::allowed_anywhere(dir.path()));
        let state_b = opened(dir.path(), &b, true);
        state_b
            .save_settings(&AgentSettings {
                enabled: true,
                ..AgentSettings::default()
            })
            .unwrap_or_else(|e| panic!("{e:?}"));
        state
            .save_settings(&AgentSettings::default())
            .unwrap_or_else(|e| panic!("{e:?}"));
        assert!(access::allowed_anywhere(dir.path()));
        state_b
            .save_settings(&AgentSettings::default())
            .unwrap_or_else(|e| panic!("{e:?}"));
        assert!(!access::allowed_anywhere(dir.path()));
        // The document is the vault's own, on this device only.
        let guard = a.lock();
        let v = &guard.as_ref().unwrap_or_else(|| panic!("open")).vault;
        assert!(
            v.get_device_settings(SETTINGS_DOC)
                .unwrap_or_else(|e| panic!("{e}"))
                .is_some()
        );
    }

    #[test]
    fn the_old_device_settings_move_into_the_vault_they_belong_to() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let (other, _) = unlocked_vault(dir.path(), "other");
        add_host(&other, "unrelated");
        let (mine, _) = unlocked_vault(dir.path(), "mine");
        let web = add_host(&mine, "web");
        write_legacy(
            dir.path(),
            &AgentSettings {
                enabled: true,
                all_hosts: false,
                hosts: vec![web.clone(), "deleted-host".into()],
                link_hosts: vec![web.clone()],
                read_only: true,
                ..AgentSettings::default()
            },
        );
        // Not unlocked yet: agents may still be allowed on this device.
        assert!(access::allowed_anywhere(dir.path()));
        // A vault without its hosts does not take them, and the old file stays.
        assert!(!opened(dir.path(), &other, true).settings().enabled);
        assert!(access::read_legacy(dir.path()).is_some());
        // Nor does a new vault.
        let (new, _) = unlocked_vault(dir.path(), "new");
        assert!(!opened(dir.path(), &new, false).settings().enabled);
        assert!(access::read_legacy(dir.path()).is_some());
        // The vault with its hosts takes them over, and the old file is gone.
        let s = opened(dir.path(), &mine, true).settings();
        assert!(s.enabled && s.read_only && !s.all_hosts);
        assert_eq!(s.hosts, std::slice::from_ref(&web));
        assert_eq!(s.link_hosts, [web]);
        assert!(access::read_legacy(dir.path()).is_none());
        assert!(access::allowed_anywhere(dir.path()));
        // Kept in the vault from now on; the other vault still allows nothing.
        assert!(opened(dir.path(), &mine, true).settings().enabled);
        assert!(!opened(dir.path(), &other, true).settings().enabled);
        // Turned off there: no vault on the device allows agents.
        opened(dir.path(), &mine, true)
            .save_settings(&AgentSettings::default())
            .unwrap_or_else(|e| panic!("{e:?}"));
        assert!(!access::allowed_anywhere(dir.path()));
    }
}
