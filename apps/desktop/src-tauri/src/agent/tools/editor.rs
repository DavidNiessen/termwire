// SPDX-License-Identifier: GPL-3.0-or-later
//! Agent tools for the built-in editor: list the open files, read their current text (with
//! unsaved changes), open a file for the user, propose a change for the user to review, and
//! read the problems language servers report.
//!
//! The documents live in the UI (Monaco models), so every tool asks the editor: the core emits
//! [`EDITOR_EVENT`] with an [`AgentEditorRequest`] and waits for `agent_editor_respond`.
//! Scoping, approvals, limits and secret masking are decided here, never in the UI.
//!
//! Rules (the same as for terminals):
//! * Files on hosts outside the host scope are hidden; files on this computer and in terminals
//!   of ad-hoc connections only with **Hosts → All hosts**, and reading them always asks.
//! * `propose_edit` changes nothing by itself: the user accepts or rejects the proposal in the
//!   editor, and accepting does not save. That review is its approval.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use specta::Type;
use std::borrow::Cow;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use super::{AgentHandler, DEFAULT_READ_BYTES, MAX_READ_BYTES, Plan, args};
use crate::agent::AgentState;

/// Event asking the editor for something an agent wants (payload: [`AgentEditorRequest`]).
pub const EDITOR_EVENT: &str = "agent://editor";
/// The request is no longer wanted: answered, timed out, or the agent stopped waiting
/// (payload: the request id). An open proposal closes.
pub const EDITOR_DONE_EVENT: &str = "agent://editor-done";

/// How long the editor has to list, read or open (it answers at once unless it loads a file).
const QUICK_TIMEOUT: Duration = Duration::from_secs(15);
/// Loading a file that is not open yet (over SSH) before a proposal.
const LOAD_TIMEOUT: Duration = Duration::from_mins(1);
/// How long a proposal waits for the user.
const PROPOSAL_TIMEOUT: Duration = Duration::from_mins(10);
/// Largest proposal (the whole new text, or the text after the edits), in bytes.
pub const MAX_PROPOSAL_BYTES: usize = 4 * 1024 * 1024;
/// Search/replace pairs in one proposal.
pub const MAX_EDITS: usize = 200;
/// Characters of the explanation shown with a proposal.
pub const MAX_DESCRIPTION: usize = 1000;
/// Problems returned by one get_diagnostics call.
const MAX_PROBLEMS: usize = 500;
/// Editor requests one connection may have open at once (proposals wait for minutes).
const MAX_OPEN_PER_CONNECTION: usize = 8;

/// What `host` may say for a file on this computer.
const LOCAL_NAMES: [&str; 2] = ["local", "this computer"];
const THIS_COMPUTER: &str = "this computer";

pub const TOOL_NAMES: [&str; 5] = [
    "list_editor_files",
    "read_editor_file",
    "open_in_editor",
    "propose_edit",
    "get_diagnostics",
];

pub fn is_editor_tool(name: &str) -> bool {
    TOOL_NAMES.contains(&name)
}

// --- Messages to and from the editor ----------------------------------------------------------

/// Where a file lives (the same shape as the file manager's `FsSource`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EditorSource {
    Local,
    #[serde(rename_all = "camelCase")]
    Remote {
        host_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Session {
        session_id: String,
    },
    /// A Docker or Podman container or a Kubernetes pod.
    Container {
        place: crate::commands::containers::ContainerPlace,
        container: container_engine::ContainerRef,
    },
}

/// A file, as the editor identifies it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorFile {
    pub source: EditorSource,
    pub path: String,
}

impl EditorFile {
    /// A stable key: what "Allow for this session" covers.
    pub fn key(&self) -> String {
        match &self.source {
            EditorSource::Local => format!("local:{}", self.path),
            EditorSource::Remote { host_id } => format!("host:{host_id}:{}", self.path),
            EditorSource::Session { session_id } => format!("session:{session_id}:{}", self.path),
            EditorSource::Container { place, container } => format!(
                "container:{}:{}",
                crate::commands::containers::container_key(place, container),
                self.path
            ),
        }
    }
}

/// A request to the editor.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentEditorRequest {
    pub id: String,
    /// The agent's name as it reports it (display only, never trusted).
    pub client: String,
    pub op: EditorOp,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EditorOp {
    /// The files open in editor tabs ([`AgentEditorResponse::Docs`]).
    List,
    /// The current text of a document ([`AgentEditorResponse::Text`]); with `load`, a file
    /// that is not open is read into a document first (without showing it).
    Read { file: EditorFile, load: bool },
    /// Opens the file for the user, at a line and column ([`AgentEditorResponse::Opened`]).
    Open {
        file: EditorFile,
        line: Option<u32>,
        column: Option<u32>,
    },
    /// Shows a comparison of the document and `text` with Accept and Reject, and answers once
    /// the user decided ([`AgentEditorResponse::Proposal`]).
    Propose {
        file: EditorFile,
        text: String,
        description: Option<String>,
    },
    /// Problems of the open documents ([`AgentEditorResponse::Diagnostics`]).
    Diagnostics,
}

/// The editor's answer.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AgentEditorResponse {
    Error {
        message: String,
    },
    Docs {
        docs: Vec<EditorDocInfo>,
    },
    Text {
        text: EditorText,
    },
    Opened,
    Proposal {
        outcome: ProposalOutcome,
        saved: bool,
    },
    Diagnostics {
        files: Vec<EditorFileProblems>,
    },
}

/// An open document.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorDocInfo {
    pub source: EditorSource,
    pub path: String,
    pub language: String,
    /// `text`, `markdown`, `table`, `image`, `hex`, …
    pub viewer: String,
    /// Has unsaved changes.
    pub dirty: bool,
    pub read_only: bool,
    /// Shown in the active group of the editor tab the user is in.
    pub active: bool,
    pub cursor_line: Option<u32>,
}

/// 1-based, columns in UTF-16 code units (as Monaco counts).
#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorPosition {
    pub line: u32,
    pub column: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorSelection {
    pub start_line: u32,
    pub start_column: u32,
    pub end_line: u32,
    pub end_column: u32,
}

/// A document's text (line breaks as `\n`, whatever the file uses).
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorText {
    pub text: String,
    pub language: String,
    pub dirty: bool,
    pub read_only: bool,
    /// `LF` or `CRLF`: what the file uses.
    pub eol: String,
    /// Where the cursor is in an editor showing the document, if one does.
    pub cursor: Option<EditorPosition>,
    /// The selection there, if it is not empty.
    pub selection: Option<EditorSelection>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProblemSeverity {
    Hint,
    Info,
    Warning,
    Error,
}

impl ProblemSeverity {
    fn as_str(self) -> &'static str {
        match self {
            Self::Hint => "hint",
            Self::Info => "info",
            Self::Warning => "warning",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorProblem {
    pub line: u32,
    pub column: u32,
    pub severity: ProblemSeverity,
    pub message: String,
    pub source: Option<String>,
    pub code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditorFileProblems {
    pub file: EditorFile,
    pub problems: Vec<EditorProblem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProposalOutcome {
    Accepted,
    Rejected,
}

// --- Waiting for the editor -------------------------------------------------------------------

/// Editor requests waiting for an answer, by id, with the connection that asked.
pub type OpenRequests = Mutex<HashMap<String, (u64, oneshot::Sender<AgentEditorResponse>)>>;

/// How a request to the editor ended.
#[derive(Debug)]
pub enum EditorAnswer {
    Answer(AgentEditorResponse),
    TimedOut,
    /// Dropped: the vault locked or agent access was turned off.
    Cancelled,
}

impl AgentState {
    /// Sends `op` to the editor and waits up to `wait` for its answer.
    pub(crate) async fn editor_request(
        &self,
        app: &AppHandle,
        connection: u64,
        client: &str,
        op: EditorOp,
        wait: Duration,
    ) -> Result<EditorAnswer, &'static str> {
        let id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = oneshot::channel();
        {
            let mut open = self.editor.lock();
            if open.values().filter(|(c, _)| *c == connection).count() >= MAX_OPEN_PER_CONNECTION {
                return Err(
                    "Too many requests to the editor are waiting (open proposals). \
                            Wait for the user to answer before asking again.",
                );
            }
            open.insert(id.clone(), (connection, tx));
        }
        // Forgets the request and closes a proposal however this call ends, also when the
        // agent cancels it (the task is then dropped while waiting).
        let _done = EditorGuard {
            state: self,
            app,
            id: &id,
        };
        let request = AgentEditorRequest {
            id: id.clone(),
            client: client.to_owned(),
            op,
        };
        if app.emit(EDITOR_EVENT, request).is_err() {
            return Err("Termwire's editor is not available.");
        }
        Ok(match tokio::time::timeout(wait, rx).await {
            Ok(Ok(r)) => EditorAnswer::Answer(r),
            Ok(Err(_)) => EditorAnswer::Cancelled,
            Err(_) => EditorAnswer::TimedOut,
        })
    }

    /// The editor's answer to request `id`.
    pub fn respond_editor(&self, id: &str, response: AgentEditorResponse) -> bool {
        self.editor
            .lock()
            .remove(id)
            .is_some_and(|(_, tx)| tx.send(response).is_ok())
    }

    /// Remembers that the agent on `connection` read `file` (see `propose_edit`).
    fn remember_read(&self, connection: u64, file: &EditorFile) {
        self.editor_reads.lock().insert((connection, file.key()));
    }

    fn has_read(&self, connection: u64, file: &EditorFile) -> bool {
        self.editor_reads.lock().contains(&(connection, file.key()))
    }
}

struct EditorGuard<'a> {
    state: &'a AgentState,
    app: &'a AppHandle,
    id: &'a str,
}

impl Drop for EditorGuard<'_> {
    fn drop(&mut self) {
        self.state.editor.lock().remove(self.id);
        let _ = self.app.emit(EDITOR_DONE_EVENT, self.id);
    }
}

// --- Scope ------------------------------------------------------------------------------------

/// A file as an agent may see it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub file: EditorFile,
    /// The saved host it is on (directly or through a terminal of that host).
    pub host_id: Option<String>,
    /// "this computer", the host's label or the terminal's label.
    pub host_label: String,
    /// On a saved host the user scoped agents to. Other files (this computer, ad-hoc
    /// connections) are only visible with "All hosts", and reading them always asks.
    pub scoped: bool,
}

/// What agents may see right now: the host scope and the open terminals.
#[derive(Debug, Clone, Default)]
pub struct EditorScope {
    pub all_hosts: bool,
    /// Saved hosts in scope: id, label, address.
    pub hosts: Vec<(String, String, String)>,
    /// Open terminals: id, saved host (if any), label.
    pub sessions: Vec<(String, Option<String>, String)>,
}

/// Which host an agent means.
#[derive(Debug, Clone, PartialEq, Eq)]
enum HostSel {
    Local,
    Saved(String),
    /// A terminal's label (ad-hoc connections are not saved hosts).
    Label(String),
}

impl EditorScope {
    fn host(&self, id: &str) -> Option<&(String, String, String)> {
        self.hosts.iter().find(|h| h.0 == id)
    }

    /// The file as agents see it, or `None` if it is outside the scope.
    pub fn target(&self, file: &EditorFile) -> Option<Target> {
        let (host_id, host_label, scoped) = match &file.source {
            EditorSource::Local => (None, THIS_COMPUTER.to_owned(), false),
            EditorSource::Remote { host_id } => {
                let h = self.host(host_id)?;
                (Some(h.0.clone()), h.1.clone(), true)
            }
            EditorSource::Session { session_id } => {
                match self.sessions.iter().find(|s| &s.0 == session_id) {
                    Some((_, Some(h), label)) => {
                        self.host(h)?;
                        (Some(h.clone()), label.clone(), true)
                    }
                    Some((_, None, label)) => (None, label.clone(), false),
                    None => (None, "a closed terminal".to_owned(), false),
                }
            }
            // A container on a saved host is in scope with its host; one on this device is
            // like this computer's files. Agents name it by its label.
            EditorSource::Container { place, container } => match place.host_id() {
                Some(h) => {
                    self.host(h)?;
                    (Some(h.to_owned()), container.label.clone(), true)
                }
                None => (None, container.label.clone(), false),
            },
        };
        if !scoped && !self.all_hosts {
            return None;
        }
        Some(Target {
            file: file.clone(),
            host_id,
            host_label,
            scoped,
        })
    }

    /// Resolves the `host` argument: "local", a saved host's id, label or address, or a
    /// terminal's label.
    fn select(&self, needle: &str) -> Result<HostSel, String> {
        let n = needle.trim();
        let lower = n.to_lowercase();
        if LOCAL_NAMES.contains(&lower.as_str()) {
            return Ok(HostSel::Local);
        }
        if let Some(h) = self.hosts.iter().find(|h| h.0 == n) {
            return Ok(HostSel::Saved(h.0.clone()));
        }
        for pick in [
            |h: &(String, String, String), n: &str| h.1.to_lowercase() == n,
            |h: &(String, String, String), n: &str| h.2.to_lowercase() == n,
        ] {
            let found: Vec<_> = self.hosts.iter().filter(|h| pick(h, &lower)).collect();
            match found.as_slice() {
                [h] => return Ok(HostSel::Saved(h.0.clone())),
                [] => {}
                many => {
                    let ids: Vec<String> =
                        many.iter().map(|h| format!("{} ({})", h.0, h.2)).collect();
                    return Err(format!(
                        "'{n}' matches several hosts; use an id: {}",
                        ids.join(", ")
                    ));
                }
            }
        }
        Ok(HostSel::Label(lower))
    }

    fn matches(t: &Target, sel: &HostSel) -> bool {
        match sel {
            HostSel::Local => t.file.source == EditorSource::Local,
            HostSel::Saved(id) => t.host_id.as_deref() == Some(id),
            HostSel::Label(l) => t.host_label.to_lowercase() == *l,
        }
    }

    /// The file an agent means: an open document at `path` (on `host`, if given), or with
    /// `closed`, a file that is not open yet (then `host` is needed).
    fn find(
        &self,
        open: &[Target],
        path: &str,
        host: Option<&str>,
        closed: bool,
    ) -> Result<Target, String> {
        let path = path.trim();
        if path.is_empty() {
            return Err("file is empty".into());
        }
        let sel = host
            .map(str::trim)
            .filter(|h| !h.is_empty())
            .map(|h| self.select(h))
            .transpose()?;
        let found: Vec<&Target> = open
            .iter()
            .filter(|t| t.file.path == path && sel.as_ref().is_none_or(|s| Self::matches(t, s)))
            .collect();
        match found.as_slice() {
            [t] => return Ok((*t).clone()),
            [] => {}
            _ => {
                return Err(format!(
                    "'{path}' is open from several hosts; pass host (see list_editor_files)"
                ));
            }
        }
        if !closed {
            return Err(format!(
                "'{path}' is not open in Termwire's editor (see list_editor_files)"
            ));
        }
        let source = match sel {
            None => {
                return Err(format!(
                    "'{path}' is not open in the editor; pass host (a host id or label, or \
                     'local' for this computer)"
                ));
            }
            Some(HostSel::Local) => {
                if !is_absolute_local(path) {
                    return Err("use an absolute path".into());
                }
                EditorSource::Local
            }
            Some(HostSel::Saved(host_id)) => {
                if !path.starts_with('/') {
                    return Err("use an absolute path".into());
                }
                EditorSource::Remote { host_id }
            }
            Some(HostSel::Label(l)) => {
                return Err(format!(
                    "no host '{l}' is available to agents (see list_hosts)"
                ));
            }
        };
        let file = EditorFile {
            source,
            path: path.to_owned(),
        };
        self.target(&file).ok_or_else(|| {
            "files on this computer are not available to agents (Settings → AI agents → Hosts)"
                .to_owned()
        })
    }
}

fn is_absolute_local(path: &str) -> bool {
    std::path::Path::new(path).is_absolute()
        || path.starts_with('/')
        || path.starts_with("\\\\")
        || path
            .as_bytes()
            .get(1..3)
            .is_some_and(|s| s == b":\\" || s == b":/")
}

// --- Proposals ----------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct Edit {
    pub search: String,
    pub replace: String,
}

/// What an agent proposes.
#[derive(Debug, Clone)]
pub enum Change {
    /// The whole new text.
    Content(String),
    /// Search/replace pairs, applied in order; each search text must occur exactly once.
    Edits(Vec<Edit>),
}

/// Checks that exactly one form was sent, within the limits.
pub fn validate_change(
    content: Option<String>,
    edits: Option<Vec<Edit>>,
) -> Result<Change, String> {
    match (content, edits) {
        (Some(_), Some(_)) => Err("send either content or edits, not both".into()),
        (None, None) => Err("send content (the whole new text) or edits".into()),
        (Some(c), None) => {
            if c.len() > MAX_PROPOSAL_BYTES {
                return Err(format!("content is larger than {MAX_PROPOSAL_BYTES} bytes"));
            }
            Ok(Change::Content(c))
        }
        (None, Some(e)) => {
            if e.is_empty() {
                return Err("edits is empty".into());
            }
            if e.len() > MAX_EDITS {
                return Err(format!("at most {MAX_EDITS} edits at once"));
            }
            if let Some(i) = e.iter().position(|e| e.search.is_empty()) {
                return Err(format!("edit {}: search is empty", i + 1));
            }
            let size: usize = e.iter().map(|e| e.search.len() + e.replace.len()).sum();
            if size > MAX_PROPOSAL_BYTES {
                return Err(format!("edits are larger than {MAX_PROPOSAL_BYTES} bytes"));
            }
            Ok(Change::Edits(e))
        }
    }
}

fn lf(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

/// The text after `change` (line breaks as `\n`, like `current`).
///
/// `view` is the text the agent was shown when secrets are masked (see [`mask_text`]). Search
/// texts are then matched against it, so whether one occurs, or occurs more than once, says
/// nothing about the masked parts the agent was not shown.
pub fn apply_change(current: &str, view: Option<&str>, change: &Change) -> Result<String, String> {
    let next = match change {
        Change::Content(c) => lf(c).into_owned(),
        Change::Edits(edits) => {
            let mut text = current.to_owned();
            let mut shown = view.map(str::to_owned);
            for (i, e) in edits.iter().enumerate() {
                let (search, replace) = (lf(&e.search), lf(&e.replace));
                let seen = shown.as_deref().unwrap_or(&text);
                match seen.match_indices(search.as_ref()).take(2).count() {
                    0 => {
                        return Err(format!(
                            "edit {}: the search text does not occur in the file's current text \
                             (read it again with read_editor_file)",
                            i + 1
                        ));
                    }
                    1 => {}
                    _ => {
                        return Err(format!(
                            "edit {}: the search text occurs more than once; include more of \
                             the surrounding lines",
                            i + 1
                        ));
                    }
                }
                // With masking, the search text occurs once in what the agent saw; it must
                // also occur once in the real text. One message for every other case, so it
                // does not tell whether a masked secret contains the search text.
                if shown.is_some() && text.match_indices(search.as_ref()).take(2).count() != 1 {
                    return Err(format!(
                        "edit {}: the search text touches text that was masked when you read \
                         the file; send the whole new text as content instead",
                        i + 1
                    ));
                }
                text = text.replacen(search.as_ref(), &replace, 1);
                if let Some(s) = shown.as_mut() {
                    *s = s.replacen(search.as_ref(), &replace, 1);
                }
                if text.len() > MAX_PROPOSAL_BYTES {
                    return Err(format!(
                        "the text would be larger than {MAX_PROPOSAL_BYTES} bytes"
                    ));
                }
            }
            text
        }
    };
    if next.len() > MAX_PROPOSAL_BYTES {
        return Err(format!(
            "the text would be larger than {MAX_PROPOSAL_BYTES} bytes"
        ));
    }
    if next == current {
        return Err("the proposal does not change the file".into());
    }
    Ok(next)
}

/// `text` with secrets masked line by line, as [`slice_lines`] shows it with `mask`.
pub fn mask_text(text: &str) -> String {
    let mut in_key = false;
    text.split('\n')
        .map(|l| mask_line(&mut in_key, l))
        .collect::<Vec<_>>()
        .join("\n")
}

// --- Reading ------------------------------------------------------------------------------------

/// Lines of a document for an agent.
#[derive(Debug, PartialEq, Eq)]
pub struct Slice {
    pub text: String,
    pub start: usize,
    /// The last line returned (whole), or `start - 1` if not even one fit.
    pub end: usize,
    pub total: usize,
    pub truncated: bool,
}

fn is_key_begin(line: &str) -> bool {
    let t = line.trim();
    t.starts_with("-----BEGIN ") && t.ends_with("PRIVATE KEY-----")
}

fn is_key_end(line: &str) -> bool {
    let t = line.trim();
    t.starts_with("-----END ") && t.ends_with("PRIVATE KEY-----")
}

/// One line with secrets masked, keeping the line structure (line numbers stay right): the
/// body lines of a private key block become `[redacted]`, other lines are masked on their own.
fn mask_line<'a>(in_key: &mut bool, line: &'a str) -> Cow<'a, str> {
    if *in_key {
        if is_key_end(line) {
            *in_key = false;
            return Cow::Borrowed(line);
        }
        return Cow::Borrowed("[redacted]");
    }
    if is_key_begin(line) {
        *in_key = true;
        return Cow::Borrowed(line);
    }
    let masked = term_intel::redact::redact(line);
    if masked == line {
        Cow::Borrowed(line)
    } else {
        Cow::Owned(masked.replace('\n', " "))
    }
}

/// Lines `start..=end` (1-based; default: all) of `text`, at most `max_bytes`, whole lines
/// unless even the first one is longer. With `mask`, secrets are masked.
pub fn slice_lines(
    text: &str,
    start: Option<usize>,
    end: Option<usize>,
    max_bytes: usize,
    mask: bool,
) -> Result<Slice, String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let total = lines.len();
    let start = start.unwrap_or(1);
    if start == 0 {
        return Err("start_line starts at 1".into());
    }
    if start > total {
        return Err(format!(
            "start_line {start} is past the end of the file ({total} lines)"
        ));
    }
    let end = end.unwrap_or(total).min(total);
    if end < start {
        return Err("end_line is before start_line".into());
    }
    // Whether the range starts inside a private key block.
    let mut in_key =
        mask && lines[..start - 1].iter().fold(false, |k, l| {
            if k { !is_key_end(l) } else { is_key_begin(l) }
        });
    let mut out = String::new();
    let mut last = start - 1;
    let mut truncated = false;
    for (i, line) in lines[start - 1..end].iter().enumerate() {
        let shown = if mask {
            mask_line(&mut in_key, line)
        } else {
            Cow::Borrowed(*line)
        };
        let extra = shown.len() + usize::from(i > 0);
        if out.len() + extra > max_bytes {
            if i == 0 {
                // One very long line: as much of it as fits.
                let mut cut = max_bytes.min(shown.len());
                while !shown.is_char_boundary(cut) {
                    cut -= 1;
                }
                out.push_str(&shown[..cut]);
            }
            truncated = true;
            break;
        }
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&shown);
        last = start + i;
    }
    Ok(Slice {
        text: out,
        start,
        end: last,
        total,
        truncated,
    })
}

// --- Plans --------------------------------------------------------------------------------------

/// An editor tool call, checked and ready to run.
#[derive(Debug)]
pub enum EditorPlan {
    List(Vec<(EditorDocInfo, Target)>),
    Read {
        target: Target,
        start: Option<usize>,
        end: Option<usize>,
        max: usize,
    },
    Open {
        target: Target,
        line: Option<u32>,
        column: Option<u32>,
    },
    Propose {
        target: Target,
        change: Change,
        description: Option<String>,
    },
    Diagnostics {
        file: Option<Target>,
        found: Vec<(Target, Vec<EditorProblem>)>,
    },
}

impl EditorPlan {
    /// Touches files that are not on a saved host in scope: asks whatever "Ask before" says.
    pub fn unscoped(&self) -> bool {
        match self {
            Self::Read { target, .. } | Self::Open { target, .. } => !target.scoped,
            Self::Diagnostics { found, .. } => found.iter().any(|(t, _)| !t.scoped),
            Self::List(_) | Self::Propose { .. } => false,
        }
    }

    /// The user reviews the change in the editor: that is the approval.
    pub fn reviewed(&self) -> bool {
        matches!(self, Self::Propose { .. })
    }

    /// The host for the approval dialog and the activity list.
    pub fn host_label(&self) -> Option<String> {
        match self {
            Self::Read { target, .. }
            | Self::Open { target, .. }
            | Self::Propose { target, .. } => Some(target.host_label.clone()),
            Self::Diagnostics { file, .. } => file.as_ref().map(|t| t.host_label.clone()),
            Self::List(_) => None,
        }
    }

    /// What "Allow for this session" covers: this one file (or this set of files).
    pub fn session_scope(&self) -> Option<String> {
        match self {
            Self::Read { target, .. } | Self::Open { target, .. } => {
                Some(format!("editor:{}", target.file.key()))
            }
            Self::Diagnostics { file, found } => {
                let mut keys: Vec<String> = match file {
                    Some(t) => vec![t.file.key()],
                    None => found.iter().map(|(t, _)| t.file.key()).collect(),
                };
                keys.sort();
                Some(format!("diagnostics:{}", keys.join("|")))
            }
            Self::List(_) | Self::Propose { .. } => None,
        }
    }

    /// (one-line summary, details for the approval dialog)
    pub fn describe(&self) -> (String, String) {
        match self {
            Self::List(docs) => (
                format!("{} files", docs.len()),
                "List the files open in the editor".to_owned(),
            ),
            Self::Read {
                target, start, end, ..
            } => {
                let range = match (start, end) {
                    (None, None) => String::new(),
                    (s, e) => format!(
                        ", lines {}–{}",
                        s.unwrap_or(1),
                        e.map_or_else(|| "end".to_owned(), |e| e.to_string())
                    ),
                };
                let path = &target.file.path;
                (
                    format!("{path}{range}"),
                    format!(
                        "Read “{path}” as it is in the editor, including unsaved changes{range}"
                    ),
                )
            }
            Self::Open { target, line, .. } => {
                let path = &target.file.path;
                let at = line.map_or_else(String::new, |l| format!(":{l}"));
                (
                    format!("{path}{at}"),
                    format!("Open “{path}{at}” in the editor"),
                )
            }
            Self::Propose {
                target,
                description,
                ..
            } => {
                let path = &target.file.path;
                let summary = match description {
                    Some(d) => format!("{path}: {}", super::shorten(d, 120).0),
                    None => path.clone(),
                };
                (summary, format!("Propose a change to “{path}”"))
            }
            Self::Diagnostics { file, found } => {
                let files: Vec<String> = found
                    .iter()
                    .map(|(t, _)| format!("{} ({})", t.file.path, t.host_label))
                    .collect();
                (
                    file.as_ref()
                        .map_or_else(|| format!("{} files", found.len()), |t| t.file.path.clone()),
                    format!(
                        "Read the errors and warnings reported for:\n{}",
                        files.join("\n")
                    ),
                )
            }
        }
    }
}

// --- The tools ------------------------------------------------------------------------------------

/// The editor dropped a request: the vault locked (it forgets every document then).
const CANCELLED: &str =
    "The Termwire vault was locked. Ask the user to unlock Termwire, then try again.";

fn unexpected() -> String {
    "Termwire's editor gave an unexpected answer".to_owned()
}

impl AgentHandler {
    fn editor_scope(&self) -> Result<EditorScope, String> {
        let settings = self.state.settings();
        let (hosts, _) = self.hosts_in_scope()?;
        let sessions = self
            .app
            .state::<crate::sessions::SessionManager>()
            .list()
            .into_iter()
            .map(|(id, info, _)| (id, info.host_id, info.label))
            .collect();
        Ok(EditorScope {
            all_hosts: settings.all_hosts,
            hosts: hosts
                .iter()
                .map(|h| (h.id.to_string(), super::label(h), h.address.clone()))
                .collect(),
            sessions,
        })
    }

    async fn editor(
        &self,
        connection: u64,
        client: &str,
        op: EditorOp,
        wait: Duration,
    ) -> Result<AgentEditorResponse, String> {
        match self
            .state
            .editor_request(&self.app, connection, client, op, wait)
            .await?
        {
            EditorAnswer::Answer(AgentEditorResponse::Error { message }) => Err(message),
            EditorAnswer::Answer(r) => Ok(r),
            EditorAnswer::TimedOut => Err(
                "Termwire's editor did not answer. Ask the user whether Termwire is open.".into(),
            ),
            EditorAnswer::Cancelled => Err(CANCELLED.into()),
        }
    }

    /// The open documents agents may see.
    async fn editor_docs(
        &self,
        scope: &EditorScope,
        connection: u64,
        client: &str,
    ) -> Result<Vec<(EditorDocInfo, Target)>, String> {
        let AgentEditorResponse::Docs { docs } = self
            .editor(connection, client, EditorOp::List, QUICK_TIMEOUT)
            .await?
        else {
            return Err(unexpected());
        };
        Ok(docs
            .into_iter()
            .filter_map(|d| {
                let file = EditorFile {
                    source: d.source.clone(),
                    path: d.path.clone(),
                };
                let t = scope.target(&file)?;
                Some((d, t))
            })
            .collect())
    }

    fn show_window(&self, focus: bool) {
        #[cfg(desktop)]
        if let Some(w) = self.app.get_webview_window("main") {
            let _ = w.show();
            let _ = w.unminimize();
            if focus {
                let _ = w.set_focus();
            } else {
                let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
            }
        }
        #[cfg(not(desktop))]
        let _ = focus;
    }

    pub(super) async fn plan_editor(
        &self,
        name: &str,
        a: Value,
        connection: u64,
        client: &str,
    ) -> Result<Plan, String> {
        #[derive(Deserialize)]
        struct Read {
            file: String,
            host: Option<String>,
            start_line: Option<usize>,
            end_line: Option<usize>,
            max_bytes: Option<u64>,
        }
        #[derive(Deserialize)]
        struct Open {
            file: String,
            host: Option<String>,
            line: Option<u32>,
            column: Option<u32>,
        }
        #[derive(Deserialize)]
        struct Propose {
            file: String,
            host: Option<String>,
            content: Option<String>,
            edits: Option<Vec<Edit>>,
            description: Option<String>,
        }
        #[derive(Deserialize)]
        struct Diagnostics {
            file: Option<String>,
            host: Option<String>,
            min_severity: Option<ProblemSeverity>,
        }
        #[derive(Deserialize)]
        struct Empty {}

        // Arguments first: nothing is asked of the editor for a call that cannot run.
        let scope = self.editor_scope()?;
        let plan = match name {
            "list_editor_files" => {
                args::<Empty>(a)?;
                EditorPlan::List(self.editor_docs(&scope, connection, client).await?)
            }
            "read_editor_file" => {
                let a: Read = args(a)?;
                if a.start_line == Some(0) || a.end_line == Some(0) {
                    return Err("lines start at 1".into());
                }
                if let (Some(s), Some(e)) = (a.start_line, a.end_line)
                    && e < s
                {
                    return Err("end_line is before start_line".into());
                }
                let open = self.editor_docs(&scope, connection, client).await?;
                let open: Vec<Target> = open.into_iter().map(|(_, t)| t).collect();
                EditorPlan::Read {
                    target: scope.find(&open, &a.file, a.host.as_deref(), false)?,
                    start: a.start_line,
                    end: a.end_line,
                    max: a
                        .max_bytes
                        .unwrap_or(DEFAULT_READ_BYTES)
                        .clamp(1, MAX_READ_BYTES) as usize,
                }
            }
            "open_in_editor" => {
                let a: Open = args(a)?;
                if a.line == Some(0) || a.column == Some(0) {
                    return Err("lines and columns start at 1".into());
                }
                let open = self.editor_docs(&scope, connection, client).await?;
                let open: Vec<Target> = open.into_iter().map(|(_, t)| t).collect();
                EditorPlan::Open {
                    target: scope.find(&open, &a.file, a.host.as_deref(), true)?,
                    line: a.line,
                    column: a.column.filter(|_| a.line.is_some()),
                }
            }
            "propose_edit" => {
                let a: Propose = args(a)?;
                let change = validate_change(a.content, a.edits)?;
                // Shown to the user: hidden and direction-changing characters made visible.
                let description = a.description.map(|d| super::visible(d.trim()));
                if description
                    .as_ref()
                    .is_some_and(|d| d.chars().count() > MAX_DESCRIPTION)
                {
                    return Err(format!(
                        "description is longer than {MAX_DESCRIPTION} characters"
                    ));
                }
                let open = self.editor_docs(&scope, connection, client).await?;
                let open: Vec<Target> = open.into_iter().map(|(_, t)| t).collect();
                let target = scope.find(&open, &a.file, a.host.as_deref(), true)?;
                // Whether search texts occur would tell what a file contains that the agent
                // was not allowed to read (or read only with secrets masked), on any host:
                // without a read first, propose_edit would be a way to read files with no
                // approval and no masking.
                if matches!(change, Change::Edits(_))
                    && !self.state.has_read(connection, &target.file)
                {
                    return Err(format!(
                        "read '{}' with read_editor_file first, or send the whole new text as \
                         content",
                        target.file.path
                    ));
                }
                EditorPlan::Propose {
                    target,
                    change,
                    description: description.filter(|d| !d.is_empty()),
                }
            }
            "get_diagnostics" => {
                let a: Diagnostics = args(a)?;
                let file = match a.file.filter(|f| !f.trim().is_empty()) {
                    Some(f) => {
                        let open = self.editor_docs(&scope, connection, client).await?;
                        let open: Vec<Target> = open.into_iter().map(|(_, t)| t).collect();
                        Some(scope.find(&open, &f, a.host.as_deref(), false)?)
                    }
                    None => None,
                };
                let AgentEditorResponse::Diagnostics { files } = self
                    .editor(connection, client, EditorOp::Diagnostics, QUICK_TIMEOUT)
                    .await?
                else {
                    return Err(unexpected());
                };
                let min = a.min_severity.unwrap_or(ProblemSeverity::Hint);
                let found = files
                    .into_iter()
                    .filter_map(|f| {
                        let t = scope.target(&f.file)?;
                        if file.as_ref().is_some_and(|w| w.file != t.file) {
                            return None;
                        }
                        let problems: Vec<EditorProblem> = f
                            .problems
                            .into_iter()
                            .filter(|p| p.severity >= min)
                            .collect();
                        (!problems.is_empty()).then_some((t, problems))
                    })
                    .collect();
                EditorPlan::Diagnostics { file, found }
            }
            other => return Err(format!("unknown tool {other}")),
        };
        Ok(Plan::Editor(plan))
    }

    pub(super) async fn execute_editor(
        &self,
        plan: EditorPlan,
        connection: u64,
        client: &str,
    ) -> Result<Value, String> {
        let redact = self.state.settings().redact_secrets;
        match plan {
            EditorPlan::List(docs) => {
                let files: Vec<Value> = docs
                    .iter()
                    .map(|(d, t)| {
                        json!({
                            "file": d.path,
                            "host": t.host_label,
                            "host_id": t.host_id,
                            "language": d.language,
                            "viewer": d.viewer,
                            "unsaved_changes": d.dirty,
                            "read_only": d.read_only,
                            "active": d.active,
                            "cursor_line": d.cursor_line,
                        })
                    })
                    .collect();
                Ok(json!({ "files": files }))
            }
            EditorPlan::Read {
                target,
                start,
                end,
                max,
            } => {
                let op = EditorOp::Read {
                    file: target.file.clone(),
                    load: false,
                };
                let AgentEditorResponse::Text { text: t } =
                    self.editor(connection, client, op, QUICK_TIMEOUT).await?
                else {
                    return Err(unexpected());
                };
                let s = slice_lines(&t.text, start, end, max, redact)?;
                self.state.remember_read(connection, &target.file);
                Ok(json!({
                    "file": target.file.path,
                    "host": target.host_label,
                    "language": t.language,
                    "unsaved_changes": t.dirty,
                    "line_endings": t.eol,
                    "total_lines": s.total,
                    "start_line": s.start,
                    "end_line": s.end,
                    "truncated": s.truncated,
                    "cursor": t.cursor.map(|c| json!({ "line": c.line, "column": c.column })),
                    "selection": t.selection.map(|s| json!({
                        "start_line": s.start_line,
                        "start_column": s.start_column,
                        "end_line": s.end_line,
                        "end_column": s.end_column,
                    })),
                    "text": s.text,
                }))
            }
            EditorPlan::Open {
                target,
                line,
                column,
            } => {
                let op = EditorOp::Open {
                    file: target.file.clone(),
                    line,
                    column,
                };
                self.editor(connection, client, op, QUICK_TIMEOUT).await?;
                self.show_window(true);
                Ok(json!({ "opened": target.file.path, "host": target.host_label, "line": line }))
            }
            EditorPlan::Propose {
                target,
                change,
                description,
            } => {
                let op = EditorOp::Read {
                    file: target.file.clone(),
                    load: true,
                };
                let AgentEditorResponse::Text { text: current } =
                    self.editor(connection, client, op, LOAD_TIMEOUT).await?
                else {
                    return Err(unexpected());
                };
                if current.read_only {
                    return Err(
                        "the file is read-only in the editor (too large, or not text)".into(),
                    );
                }
                let view = redact.then(|| mask_text(&current.text));
                let text = apply_change(&current.text, view.as_deref(), &change)?;
                self.show_window(false);
                let op = EditorOp::Propose {
                    file: target.file.clone(),
                    text,
                    description,
                };
                match self
                    .state
                    .editor_request(&self.app, connection, client, op, PROPOSAL_TIMEOUT)
                    .await?
                {
                    EditorAnswer::Answer(AgentEditorResponse::Proposal { outcome, saved }) => {
                        Ok(match outcome {
                            ProposalOutcome::Accepted => json!({
                                "result": "accepted",
                                "saved": saved,
                                "note": if saved {
                                    "The user accepted and saved the change."
                                } else {
                                    "The change is in the user's editor but not saved yet; the user saves it."
                                },
                            }),
                            ProposalOutcome::Rejected => json!({
                                "result": "rejected",
                                "saved": false,
                                "note": "The user rejected the proposal. Do not propose it again unchanged; ask the user.",
                            }),
                        })
                    }
                    EditorAnswer::Answer(AgentEditorResponse::Error { message }) => Err(message),
                    EditorAnswer::Answer(_) => Err(unexpected()),
                    EditorAnswer::TimedOut => Ok(json!({
                        "result": "timed out",
                        "saved": false,
                        "note": "The user did not answer within 10 minutes; the proposal was closed.",
                    })),
                    EditorAnswer::Cancelled => Err(CANCELLED.into()),
                }
            }
            EditorPlan::Diagnostics { found, .. } => {
                let mut problems = Vec::new();
                let mut truncated = false;
                'files: for (t, list) in &found {
                    for p in list {
                        if problems.len() == MAX_PROBLEMS {
                            truncated = true;
                            break 'files;
                        }
                        let message = if redact {
                            term_intel::redact::redact(&p.message)
                        } else {
                            p.message.clone()
                        };
                        problems.push(json!({
                            "file": t.file.path,
                            "host": t.host_label,
                            "line": p.line,
                            "column": p.column,
                            "severity": p.severity.as_str(),
                            "message": message,
                            "source": p.source,
                            "code": p.code,
                        }));
                    }
                }
                Ok(json!({
                    "problems": problems,
                    "truncated": truncated,
                    "note": "Only files open in the editor are checked, by Monaco's built-in language support and the language servers the user set up.",
                }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(all_hosts: bool) -> EditorScope {
        EditorScope {
            all_hosts,
            hosts: vec![
                ("h1".into(), "web".into(), "10.0.0.1".into()),
                ("h2".into(), "db".into(), "10.0.0.2".into()),
            ],
            sessions: vec![
                ("s1".into(), Some("h1".into()), "web".into()),
                ("s2".into(), None, "me@1.2.3.4".into()),
                ("s3".into(), Some("gone".into()), "old".into()),
            ],
        }
    }

    fn file(source: EditorSource, path: &str) -> EditorFile {
        EditorFile {
            source,
            path: path.into(),
        }
    }

    fn remote(id: &str) -> EditorSource {
        EditorSource::Remote { host_id: id.into() }
    }

    fn session(id: &str) -> EditorSource {
        EditorSource::Session {
            session_id: id.into(),
        }
    }

    #[test]
    fn local_and_ad_hoc_files_follow_the_host_scope() {
        let all = scope(true);
        let local = all
            .target(&file(EditorSource::Local, "/x"))
            .unwrap_or_else(|| panic!("visible with all hosts"));
        assert!(!local.scoped);
        assert_eq!(local.host_label, "this computer");
        let web = all
            .target(&file(remote("h1"), "/etc/x"))
            .unwrap_or_else(|| panic!("in scope"));
        assert!(web.scoped);
        assert_eq!(web.host_label, "web");
        let via_terminal = all
            .target(&file(session("s1"), "/a"))
            .unwrap_or_else(|| panic!("terminal of a saved host"));
        assert!(via_terminal.scoped);
        assert_eq!(via_terminal.host_id.as_deref(), Some("h1"));
        let ad_hoc = all
            .target(&file(session("s2"), "/a"))
            .unwrap_or_else(|| panic!("ad-hoc with all hosts"));
        assert!(!ad_hoc.scoped);
        // Hosts out of scope (not in the list) are hidden, also through a terminal.
        assert!(all.target(&file(remote("h9"), "/a")).is_none());
        assert!(all.target(&file(session("s3"), "/a")).is_none());

        let selected = scope(false);
        assert!(selected.target(&file(EditorSource::Local, "/x")).is_none());
        assert!(selected.target(&file(session("s2"), "/a")).is_none());
        assert!(selected.target(&file(session("gone"), "/a")).is_none());
        assert!(selected.target(&file(remote("h2"), "/a")).is_some());
    }

    fn container(place: crate::commands::containers::ContainerPlace) -> EditorSource {
        EditorSource::Container {
            place,
            container: container_engine::ContainerRef {
                runtime: container_engine::Runtime::Docker,
                target: "api".into(),
                label: "api".into(),
                sudo: false,
                context: None,
                namespace: None,
                container: None,
                workload: None,
                user: None,
            },
        }
    }

    #[test]
    fn containers_follow_the_scope_of_their_host() {
        use crate::commands::containers::ContainerPlace;
        let on = |h: &str| container(ContainerPlace::Host { host_id: h.into() });
        let selected = scope(false);
        let t = selected
            .target(&file(on("h1"), "/app/main.py"))
            .unwrap_or_else(|| panic!("its host is in scope"));
        assert!(t.scoped);
        assert_eq!(t.host_id.as_deref(), Some("h1"));
        assert_eq!(t.host_label, "api");
        assert!(selected.target(&file(on("h9"), "/a")).is_none());
        assert!(
            selected
                .target(&file(container(ContainerPlace::Local), "/a"))
                .is_none(),
            "a container here is like this computer"
        );
        assert!(
            scope(true)
                .target(&file(container(ContainerPlace::Local), "/a"))
                .is_some()
        );
        let a = file(on("h1"), "/a").key();
        assert_ne!(a, file(on("h2"), "/a").key());
        assert_ne!(a, file(container(ContainerPlace::Local), "/a").key());
    }

    #[test]
    fn files_are_found_by_path_and_host() {
        let s = scope(true);
        let open: Vec<Target> = [
            file(EditorSource::Local, "/srv/app.py"),
            file(remote("h1"), "/srv/app.py"),
            file(remote("h2"), "/etc/my.cnf"),
            file(session("s2"), "/tmp/a"),
        ]
        .iter()
        .filter_map(|f| s.target(f))
        .collect();
        assert!(
            s.find(&open, "/srv/app.py", None, false)
                .is_err_and(|e| e.contains("several hosts"))
        );
        let local = s.find(&open, "/srv/app.py", Some("local"), false);
        assert_eq!(local.map(|t| t.file.source), Ok(EditorSource::Local));
        for host in ["web", "WEB", "10.0.0.1", "h1"] {
            let t = s.find(&open, "/srv/app.py", Some(host), false);
            assert_eq!(t.map(|t| t.file.source), Ok(remote("h1")), "{host}");
        }
        assert!(s.find(&open, "/etc/my.cnf", None, false).is_ok());
        // An ad-hoc connection by its terminal's label.
        assert!(s.find(&open, "/tmp/a", Some("me@1.2.3.4"), false).is_ok());
        assert!(
            s.find(&open, "/nope", Some("web"), false)
                .is_err_and(|e| e.contains("not open"))
        );
        assert!(s.find(&open, "  ", None, false).is_err());
    }

    #[test]
    fn closed_files_need_a_host_and_an_absolute_path() {
        let s = scope(true);
        let t = s.find(&[], "/etc/hosts", Some("db"), true);
        assert_eq!(t.map(|t| t.file.source), Ok(remote("h2")));
        assert!(
            s.find(&[], "/etc/hosts", None, true)
                .is_err_and(|e| e.contains("pass host"))
        );
        assert!(
            s.find(&[], "etc/hosts", Some("db"), true)
                .is_err_and(|e| e.contains("absolute"))
        );
        assert!(
            s.find(&[], "/x", Some("nobody"), true)
                .is_err_and(|e| e.contains("no host"))
        );
        assert!(
            s.find(&[], "/home/me/a.txt", Some("this computer"), true)
                .is_ok()
        );
        assert!(
            scope(false)
                .find(&[], "/home/me/a.txt", Some("local"), true)
                .is_err_and(|e| e.contains("not available"))
        );
    }

    #[test]
    fn ambiguous_host_names_are_refused() {
        let mut s = scope(true);
        s.hosts.push(("h3".into(), "web".into(), "10.0.0.3".into()));
        assert!(
            s.find(&[], "/a", Some("web"), true)
                .is_err_and(|e| e.contains("several hosts"))
        );
    }

    fn edit(search: &str, replace: &str) -> Edit {
        Edit {
            search: search.into(),
            replace: replace.into(),
        }
    }

    #[test]
    fn changes_are_validated() {
        assert!(validate_change(None, None).is_err());
        assert!(validate_change(Some("a".into()), Some(vec![edit("a", "b")])).is_err());
        assert!(validate_change(None, Some(vec![])).is_err());
        assert!(
            validate_change(None, Some(vec![edit("", "b")])).is_err_and(|e| e.contains("edit 1"))
        );
        let many = vec![edit("a", "b"); MAX_EDITS + 1];
        assert!(validate_change(None, Some(many)).is_err());
        let big = "x".repeat(MAX_PROPOSAL_BYTES + 1);
        assert!(validate_change(Some(big.clone()), None).is_err());
        assert!(validate_change(None, Some(vec![edit("a", &big)])).is_err());
        assert!(validate_change(Some(String::new()), None).is_ok());
    }

    #[test]
    fn edits_apply_in_order_and_must_match_once() {
        let text = "fn a() {}\nfn b() {}\n";
        let change = Change::Edits(vec![edit("fn a()", "fn alpha()"), edit("alpha", "first")]);
        assert_eq!(
            apply_change(text, None, &change),
            Ok("fn first() {}\nfn b() {}\n".to_owned())
        );
        let twice = Change::Edits(vec![edit("fn", "def")]);
        assert!(apply_change(text, None, &twice).is_err_and(|e| e.contains("more than once")));
        let missing = Change::Edits(vec![edit("fn a()", "x"), edit("zzz", "y")]);
        assert!(apply_change(text, None, &missing).is_err_and(|e| e.starts_with("edit 2")));
        // Windows line endings from the agent match the document's `\n`.
        let crlf = Change::Edits(vec![edit("{}\r\nfn b", "{}\r\n\r\nfn b")]);
        assert_eq!(
            apply_change(text, None, &crlf),
            Ok("fn a() {}\n\nfn b() {}\n".to_owned())
        );
        assert_eq!(
            apply_change(text, None, &Change::Content("x\r\ny".into())),
            Ok("x\ny".to_owned())
        );
        assert!(
            apply_change(text, None, &Change::Content(text.into()))
                .is_err_and(|e| e.contains("does not change"))
        );
    }

    #[test]
    fn masked_secrets_cannot_be_probed_with_edits() {
        let text = "user=me\npassword=hunter2\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n\
                    -----END OPENSSH PRIVATE KEY-----\n";
        let view = mask_text(text);
        assert!(!view.contains("hunter2") && !view.contains("b3Bl"));
        // A right and a wrong guess at a masked secret get the same answer.
        for (right, wrong) in [
            ("password=hunter2", "password=zzzzzzz"),
            ("b3Bl", "zzzz"),
            ("KEY-----\nb3Bl", "KEY-----\nzzzz"),
        ] {
            let probe =
                |s: &str| apply_change(text, Some(&view), &Change::Edits(vec![edit(s, "x")]));
            assert!(probe(right).is_err());
            assert_eq!(probe(right), probe(wrong), "{right}");
        }
        // Text the agent saw can still be edited, and the secrets stay as they were.
        assert_eq!(
            apply_change(
                text,
                Some(&view),
                &Change::Edits(vec![edit("user=me", "user=you")])
            ),
            Ok(text.replace("user=me", "user=you"))
        );
    }

    #[test]
    fn edits_cannot_grow_past_the_limit() {
        let text = "a".repeat(MAX_PROPOSAL_BYTES - 10) + "X";
        let change = Change::Edits(vec![edit("X", &"b".repeat(100))]);
        assert!(apply_change(&text, None, &change).is_err_and(|e| e.contains("larger")));
    }

    #[test]
    fn line_ranges_and_limits() {
        let text = "one\ntwo\nthree\nfour";
        let all = slice_lines(text, None, None, 1000, false);
        assert_eq!(
            all,
            Ok(Slice {
                text: text.into(),
                start: 1,
                end: 4,
                total: 4,
                truncated: false
            })
        );
        let mid =
            slice_lines(text, Some(2), Some(3), 1000, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            (mid.text.as_str(), mid.start, mid.end),
            ("two\nthree", 2, 3)
        );
        // An end past the last line is the last line.
        let tail =
            slice_lines(text, Some(4), Some(99), 1000, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((tail.text.as_str(), tail.end), ("four", 4));
        assert!(slice_lines(text, Some(5), None, 1000, false).is_err());
        assert!(slice_lines(text, Some(0), None, 1000, false).is_err());
        assert!(slice_lines(text, Some(3), Some(2), 1000, false).is_err());
        // Whole lines up to the limit.
        let cut = slice_lines(text, None, None, 9, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            (cut.text.as_str(), cut.end, cut.truncated),
            ("one\ntwo", 2, true)
        );
        // A first line longer than the limit is cut at a character boundary.
        let wide = slice_lines("ééééé\nx", None, None, 5, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            (wide.text.as_str(), wide.end, wide.truncated),
            ("éé", 0, true)
        );
        // A trailing line break is an empty last line, as in the editor.
        assert_eq!(
            slice_lines("a\n", None, None, 10, false).map(|s| s.total),
            Ok(2)
        );
    }

    #[test]
    fn secrets_are_masked_without_moving_lines() {
        let text = "token = \"ghp_0123456789abcdefghijABCDEFGHIJ012345\"\n\
                    -----BEGIN OPENSSH PRIVATE KEY-----\n\
                    b3BlbnNzaC1rZXktdjEAAAAA\n\
                    AAAA\n\
                    -----END OPENSSH PRIVATE KEY-----\n\
                    done";
        let s = slice_lines(text, None, None, 10_000, true).unwrap_or_else(|e| panic!("{e}"));
        let lines: Vec<&str> = s.text.lines().collect();
        assert_eq!(lines.len(), 6);
        assert!(!lines[0].contains("ghp_0123"), "{}", lines[0]);
        assert_eq!(lines[2], "[redacted]");
        assert_eq!(lines[3], "[redacted]");
        assert_eq!(lines[5], "done");
        // A range that starts inside the key block is still masked.
        let inner =
            slice_lines(text, Some(4), Some(6), 10_000, true).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            inner.text,
            "[redacted]\n-----END OPENSSH PRIVATE KEY-----\ndone"
        );
        // Without masking, the text is returned as is.
        let plain =
            slice_lines(text, Some(3), Some(3), 10_000, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(plain.text, "b3BlbnNzaC1rZXktdjEAAAAA");
    }

    #[test]
    fn editor_answers_reach_the_waiting_call_and_locking_drops_them() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let state = AgentState::new(dir.path(), std::sync::Arc::default());
        let (tx, mut rx) = oneshot::channel();
        state.editor.lock().insert("a".into(), (1, tx));
        assert!(state.respond_editor("a", AgentEditorResponse::Opened));
        assert!(matches!(rx.try_recv(), Ok(AgentEditorResponse::Opened)));
        // Answered once: a second answer (or one for an unknown id) is refused.
        assert!(!state.respond_editor("a", AgentEditorResponse::Opened));

        let (tx, mut rx) = oneshot::channel();
        state.editor.lock().insert("b".into(), (1, tx));
        let f = file(EditorSource::Local, "/a");
        state.remember_read(1, &f);
        assert!(state.has_read(1, &f) && !state.has_read(2, &f));
        state.on_vault_locked();
        assert!(state.editor.lock().is_empty());
        assert!(matches!(
            rx.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        assert!(!state.has_read(1, &f));
    }

    #[test]
    fn approvals_cover_one_file() {
        let s = scope(true);
        let local = s
            .target(&file(EditorSource::Local, "/a"))
            .unwrap_or_else(|| panic!("visible"));
        let web = s
            .target(&file(remote("h1"), "/a"))
            .unwrap_or_else(|| panic!("visible"));
        let read = |t: &Target| EditorPlan::Read {
            target: t.clone(),
            start: None,
            end: None,
            max: 10,
        };
        assert!(read(&local).unscoped());
        assert!(!read(&web).unscoped());
        assert_ne!(read(&local).session_scope(), read(&web).session_scope());
        let propose = EditorPlan::Propose {
            target: local.clone(),
            change: Change::Content("x".into()),
            description: None,
        };
        assert!(propose.reviewed() && !propose.unscoped());
        assert_eq!(propose.session_scope(), None);
        let diagnostics = EditorPlan::Diagnostics {
            file: None,
            found: vec![(web.clone(), vec![]), (local.clone(), vec![])],
        };
        assert!(diagnostics.unscoped());
        let only_web = EditorPlan::Diagnostics {
            file: None,
            found: vec![(web, vec![])],
        };
        assert!(!only_web.unscoped());
        assert_ne!(diagnostics.session_scope(), only_web.session_scope());
    }

    #[test]
    fn editor_answers_deserialize() {
        let r: AgentEditorResponse = serde_json::from_value(json!({
            "kind": "proposal", "outcome": "accepted", "saved": true
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        assert!(matches!(
            r,
            AgentEditorResponse::Proposal {
                outcome: ProposalOutcome::Accepted,
                saved: true
            }
        ));
        let docs: AgentEditorResponse = serde_json::from_value(json!({
            "kind": "docs",
            "docs": [{
                "source": { "type": "remote", "hostId": "h1" }, "path": "/a", "language": "rust",
                "viewer": "text", "dirty": true, "readOnly": false, "active": true, "cursorLine": 3
            }]
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        assert!(
            matches!(docs, AgentEditorResponse::Docs { docs } if docs[0].source == remote("h1"))
        );
        let op = serde_json::to_value(EditorOp::Read {
            file: file(session("s1"), "/a"),
            load: true,
        })
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            op,
            json!({ "kind": "read", "file": { "source": { "type": "session", "sessionId": "s1" }, "path": "/a" }, "load": true })
        );
    }
}
