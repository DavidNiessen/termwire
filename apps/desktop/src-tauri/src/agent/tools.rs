// SPDX-License-Identifier: GPL-3.0-or-later
//! The MCP tools offered to AI agents.

pub mod editor;
pub(crate) mod links;
pub(crate) mod terminal;

use core_model::{Group, Host, PortForwardRule, Snippet, SnippetId};
use mcp_server::{CallContext, Tool, ToolAnnotations, ToolResult};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::{
    AgentApprovalRequest, AgentState, ApprovalOrigin, ApprovalPolicy, AuditEntry, AuditOutcome,
    OPEN_TERMINAL_EVENT, now_ms,
};
use crate::commands::files::{FilesState, FsSource};
use crate::commands::forwarding;
use crate::error::{CmdError, ErrorCode};
use crate::state::AppState;
use editor::EditorPlan;
use term_intel::control;
use terminal::RunPlan;

/// Usage notes sent to the model in `initialize`.
pub const INSTRUCTIONS: &str = "Termwire gives you access to the servers saved in the user's \
Termwire vault. Start with list_hosts and refer to hosts by their id or label. Credentials \
never leave Termwire: connections are opened by the app with the user's saved keys. Actions \
may require the user's approval in the app, so calls can take a while; if a call is denied, do \
not retry it unchanged — ask the user. Commands run non-interactively (no TTY): avoid pagers and \
prompts (use flags like -y, --no-pager), and prefer read-only inspection before changing \
anything. Use open_terminal when the user should take over interactively. list_terminals and \
read_terminal show what happens in the terminals the user has open (e.g. to explain an error \
they just got); type_in_terminal types into one of them where the user can watch. \
run_in_terminal runs a command in a new terminal tab or split the user sees (wait_for_command \
waits for it), send_keys types text and keys into a running program, close_terminal closes a \
terminal. \
list_editor_files, read_editor_file and get_diagnostics show the files open in Termwire's \
built-in editor (including unsaved changes) and their problems; open_in_editor shows the user \
a file, and propose_edit lets the user review a change and accept or reject it.";

const DEFAULT_TIMEOUT_SECS: u64 = 120;
const MAX_TIMEOUT_SECS: u64 = 1800;
const MAX_EXEC_OUTPUT: usize = 8 * 1024 * 1024;
/// Characters of stdout/stderr returned to the model (head and tail are kept).
const MAX_RETURNED_OUTPUT: usize = 60_000;
const DEFAULT_READ_BYTES: u64 = 256 * 1024;
const MAX_READ_BYTES: u64 = 4 * 1024 * 1024;
/// The most a command's stdin or a written file may hold: all of it is shown for approval,
/// so it must stay small enough for a person to read.
const MAX_REVIEW_BYTES: usize = 1024 * 1024;
const MAX_LIST_ENTRIES: usize = 2000;

struct Def {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    /// Changes something (always needs approval unless granted for the session).
    changes: bool,
    destructive: bool,
    schema: fn() -> Value,
}

const HOST: &str = "Host id, label or address (see list_hosts).";
const TERMINAL: &str = "Terminal id or label (see list_terminals).";
const EDITOR_FILE: &str = "Path of a file open in the editor (see list_editor_files).";
const EDITOR_HOST: &str = "Host id or label, or 'local' for this computer; needed when the \
                           same path is open from several hosts.";
const EDITOR_HOST_CLOSED: &str = "Host id or label, or 'local' for this computer. Needed when \
                                  the file is not open in the editor yet.";
/// Output returned by the terminal tools, in characters.
const MAX_TERMINAL_OUTPUT: usize = 40_000;

fn obj(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

const DEFS: &[Def] = &[
    Def {
        name: "list_hosts",
        title: "List hosts",
        description: "Lists the SSH hosts the user saved in Termwire (id, label, address, port, \
                      username, group, tags, OS). Never includes credentials.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({ "query": { "type": "string", "description": "Filter by label, address, group or tag." } }),
                &[],
            )
        },
    },
    Def {
        name: "list_snippets",
        title: "List snippets",
        description: "Lists the user's saved command snippets with their {{variables}}.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({ "query": { "type": "string", "description": "Filter by label, script or tag." } }),
                &[],
            )
        },
    },
    Def {
        name: "list_port_forwards",
        title: "List port forwards",
        description: "Lists saved port-forwarding rules and whether each is running.",
        changes: false,
        destructive: false,
        schema: || obj(json!({}), &[]),
    },
    Def {
        name: "list_directory",
        title: "List directory",
        description: "Lists a directory on a host over SFTP (defaults to the home directory).",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "host": { "type": "string", "description": HOST },
                    "path": { "type": "string", "description": "Absolute or home-relative path." }
                }),
                &["host"],
            )
        },
    },
    Def {
        name: "read_file",
        title: "Read file",
        description: "Reads a file on a host over SFTP. Text is returned as is; use encoding \
                      'base64' for binary files.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "host": { "type": "string", "description": HOST },
                    "path": { "type": "string" },
                    "max_bytes": { "type": "integer", "minimum": 1, "maximum": MAX_READ_BYTES, "default": DEFAULT_READ_BYTES },
                    "encoding": { "type": "string", "enum": ["text", "base64"], "default": "text" }
                }),
                &["host", "path"],
            )
        },
    },
    Def {
        name: "run_command",
        title: "Run command",
        description: "Runs a shell command on a host (non-interactive, no TTY) and returns stdout, \
                      stderr and the exit status. Long output is shortened in the middle.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "host": { "type": "string", "description": HOST },
                    "command": { "type": "string" },
                    "stdin": { "type": "string", "description": "Text written to the command's standard input." },
                    "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": MAX_TIMEOUT_SECS, "default": DEFAULT_TIMEOUT_SECS }
                }),
                &["host", "command"],
            )
        },
    },
    Def {
        name: "run_snippet",
        title: "Run snippet",
        description: "Runs a saved snippet on a host, filling its {{variables}} (defaults apply \
                      when a value is omitted).",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "host": { "type": "string", "description": HOST },
                    "snippet": { "type": "string", "description": "Snippet id or label (see list_snippets)." },
                    "variables": { "type": "object", "additionalProperties": { "type": "string" } },
                    "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": MAX_TIMEOUT_SECS, "default": DEFAULT_TIMEOUT_SECS }
                }),
                &["host", "snippet"],
            )
        },
    },
    Def {
        name: "write_file",
        title: "Write file",
        description: "Writes a file on a host over SFTP. mode: 'overwrite' (default), 'create' \
                      (fail if it exists) or 'append'.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "host": { "type": "string", "description": HOST },
                    "path": { "type": "string" },
                    "content": { "type": "string" },
                    "encoding": { "type": "string", "enum": ["text", "base64"], "default": "text" },
                    "mode": { "type": "string", "enum": ["overwrite", "create", "append"], "default": "overwrite" }
                }),
                &["host", "path", "content"],
            )
        },
    },
    Def {
        name: "make_directory",
        title: "Make directory",
        description: "Creates a directory on a host over SFTP.",
        changes: true,
        destructive: false,
        schema: || {
            obj(
                json!({ "host": { "type": "string", "description": HOST }, "path": { "type": "string" } }),
                &["host", "path"],
            )
        },
    },
    Def {
        name: "delete_path",
        title: "Delete file or empty directory",
        description: "Deletes a file, symlink or empty directory on a host over SFTP (not recursive).",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({ "host": { "type": "string", "description": HOST }, "path": { "type": "string" } }),
                &["host", "path"],
            )
        },
    },
    Def {
        name: "start_port_forward",
        title: "Start port forward",
        description: "Starts a saved port-forwarding rule.",
        changes: true,
        destructive: false,
        schema: || {
            obj(
                json!({ "rule": { "type": "string", "description": "Rule id or label (see list_port_forwards)." } }),
                &["rule"],
            )
        },
    },
    Def {
        name: "stop_port_forward",
        title: "Stop port forward",
        description: "Stops a running port-forwarding rule.",
        changes: true,
        destructive: false,
        schema: || {
            obj(
                json!({ "rule": { "type": "string", "description": "Rule id or label." } }),
                &["rule"],
            )
        },
    },
    Def {
        name: "list_terminals",
        title: "List open terminals",
        description: "Lists the terminal tabs the user has open in Termwire (SSH, local shell, \
                      serial) with their working directory, status (running, idle, or unknown \
                      without shell integration), the running command, the last command and its \
                      exit status, and the status programs in them report (an agent or build \
                      that is working, blocked waiting for the user, done or failed). Use \
                      read_terminal to see their output.",
        changes: false,
        destructive: false,
        schema: || obj(json!({}), &[]),
    },
    Def {
        name: "read_terminal",
        title: "Read terminal output",
        description: "Reads what happened in one of the user's open terminals: the most recent \
                      commands with their output and exit status (when the shell has Termwire's \
                      shell integration), or else the last lines of output. Use it to see what \
                      the user is looking at, e.g. to explain an error.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "terminal": { "type": "string", "description": TERMINAL },
                    "commands": { "type": "integer", "minimum": 1, "maximum": 20, "default": 5, "description": "How many recent commands to return." },
                    "lines": { "type": "integer", "minimum": 1, "maximum": 1000, "default": 120, "description": "Lines of plain output to return when commands are not tracked. Given without commands, the last lines of plain output are returned instead of commands." }
                }),
                &["terminal"],
            )
        },
    },
    Def {
        name: "type_in_terminal",
        title: "Type in terminal",
        description: "Types a command into one of the user's open terminals, where the user sees \
                      it. With run=true it presses Enter and waits for the command to finish \
                      (when the shell has shell integration) and returns its output; otherwise \
                      the user can review and run it. Interactive programs keep running in the \
                      user's terminal.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "terminal": { "type": "string", "description": TERMINAL },
                    "text": { "type": "string", "description": "One command line (no newlines)." },
                    "run": { "type": "boolean", "default": false, "description": "Press Enter after typing." },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": MAX_TIMEOUT_SECS, "default": 30, "description": "With run: how long to wait for the command to finish." }
                }),
                &["terminal", "text"],
            )
        },
    },
    Def {
        name: "run_in_terminal",
        title: "Run in new terminal",
        description: "Opens a new terminal for the user in Termwire, a tab or a split next to \
                      an open terminal, and runs a command line in its shell, where the user \
                      sees it. With terminal, the new one is like it (the same host, or a local \
                      shell); else give host (or 'local'). Without keep_open the terminal \
                      closes when the command succeeds (a failed one stays open), so use \
                      wait_seconds to get its exit status and output, or keep_open to read it \
                      later with read_terminal. Needs \
                      shell integration in the new terminal. Returns the new terminal's id.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "command": { "type": "string", "description": "One command line, as typed at the prompt." },
                    "terminal": { "type": "string", "description": "Open it like this terminal (id or label), and next to it with split." },
                    "host": { "type": "string", "description": "Without terminal: a host id or label, or 'local' for a shell on this computer." },
                    "split": { "type": "string", "enum": ["right", "left", "up", "down"], "description": "Split the terminal's pane; omitted: a new tab." },
                    "label": { "type": "string", "maxLength": control::MAX_LABEL_CHARS, "description": "Title of the new tab or pane." },
                    "cwd": { "type": "string", "description": "Folder to run the command in." },
                    "focus": { "type": "boolean", "default": true, "description": "Show the new terminal and give it the keyboard." },
                    "keep_open": { "type": "boolean", "default": false, "description": "Keep the terminal (its shell) open after the command ends." },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": MAX_TIMEOUT_SECS, "default": 0, "description": "Wait this long for the command to finish." }
                }),
                &["command"],
            )
        },
    },
    Def {
        name: "send_keys",
        title: "Send keys to terminal",
        description: "Types text and presses keys in one of the user's open terminals, also \
                      while a program runs there (a REPL, an editor, a pager, a prompt): first \
                      the text (a line break presses Enter), then the keys in order. Keys are \
                      names such as enter, tab, esc, space, backspace, up, down, left, right, \
                      home, end, pgup, pgdn, f1-f12, ctrl+c, alt+x, shift+tab, or a single \
                      character. Refused while the terminal asks for a password. For a command \
                      at the shell prompt, prefer type_in_terminal.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "terminal": { "type": "string", "description": TERMINAL },
                    "text": { "type": "string", "maxLength": control::MAX_TEXT_BYTES, "description": "Text to type." },
                    "keys": { "type": "array", "maxItems": control::MAX_KEYS, "items": { "type": "string" }, "description": "Keys to press after the text." }
                }),
                &["terminal"],
            )
        },
    },
    Def {
        name: "wait_for_command",
        title: "Wait for command",
        description: "Waits until the command running in one of the user's terminals finishes \
                      (needs shell integration) and returns its exit status, or, when none \
                      runs, the last command's at once. A command started by run_in_terminal \
                      that has not started yet is waited for too. Returns timed_out when it \
                      runs longer than timeout_seconds.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "terminal": { "type": "string", "description": TERMINAL },
                    "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": MAX_TIMEOUT_SECS, "default": DEFAULT_TIMEOUT_SECS }
                }),
                &["terminal"],
            )
        },
    },
    Def {
        name: "close_terminal",
        title: "Close terminal",
        description: "Closes one of the user's terminals (its tab or split pane) and ends what \
                      runs in it. A terminal this connection opened with run_in_terminal is \
                      closed without asking the user.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({ "terminal": { "type": "string", "description": TERMINAL } }),
                &["terminal"],
            )
        },
    },
    Def {
        name: "list_editor_files",
        title: "List editor files",
        description: "Lists the files open in Termwire's built-in editor: path, host ('this \
                      computer' for local files), language, whether it has unsaved changes, \
                      which one the user is looking at, and the cursor line. Use \
                      read_editor_file for their current text.",
        changes: false,
        destructive: false,
        schema: || obj(json!({}), &[]),
    },
    Def {
        name: "read_editor_file",
        title: "Read editor file",
        description: "Reads the current text of a file open in Termwire's editor, including \
                      unsaved changes, with the cursor and selection. Optionally only some \
                      lines. Line breaks are returned as LF.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "file": { "type": "string", "description": EDITOR_FILE },
                    "host": { "type": "string", "description": EDITOR_HOST },
                    "start_line": { "type": "integer", "minimum": 1, "description": "First line to return (1-based)." },
                    "end_line": { "type": "integer", "minimum": 1, "description": "Last line to return." },
                    "max_bytes": { "type": "integer", "minimum": 1, "maximum": MAX_READ_BYTES, "default": DEFAULT_READ_BYTES }
                }),
                &["file"],
            )
        },
    },
    Def {
        name: "open_in_editor",
        title: "Open in editor",
        description: "Opens a file in Termwire's editor for the user, optionally at a line and \
                      column, to show them something. It returns nothing of the file; use \
                      read_editor_file to read it.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "file": { "type": "string", "description": "Absolute path of the file." },
                    "host": { "type": "string", "description": EDITOR_HOST_CLOSED },
                    "line": { "type": "integer", "minimum": 1 },
                    "column": { "type": "integer", "minimum": 1 }
                }),
                &["file"],
            )
        },
    },
    Def {
        name: "propose_edit",
        title: "Propose edit",
        description: "Proposes a change to a file for the user to review in Termwire's editor. \
                      Termwire shows the current text (with unsaved changes) next to your \
                      proposal with Accept and Reject, and waits for the user (up to 10 \
                      minutes). Accepting changes the document without saving it. Send either \
                      content (the whole new text) or edits (search/replace pairs applied in \
                      order; each search text must occur exactly once, so include enough \
                      context; edits need a read_editor_file of the file first). Returns accepted, rejected or timed out, and whether the user \
                      saved.",
        changes: true,
        destructive: true,
        schema: || {
            obj(
                json!({
                    "file": { "type": "string", "description": "Absolute path of the file (it is opened if needed)." },
                    "host": { "type": "string", "description": EDITOR_HOST_CLOSED },
                    "content": { "type": "string", "description": "The whole new text of the file." },
                    "edits": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": editor::MAX_EDITS,
                        "items": obj(
                            json!({
                                "search": { "type": "string", "description": "Exact text to replace; must occur once." },
                                "replace": { "type": "string" }
                            }),
                            &["search", "replace"],
                        )
                    },
                    "description": { "type": "string", "maxLength": editor::MAX_DESCRIPTION, "description": "A short explanation shown to the user." }
                }),
                &["file"],
            )
        },
    },
    Def {
        name: "get_diagnostics",
        title: "Get diagnostics",
        description: "Lists the problems (errors, warnings, hints) that the editor's language \
                      support and language servers report for the files open in Termwire's \
                      editor, or for one of them: file, line, column, severity, message, source.",
        changes: false,
        destructive: false,
        schema: || {
            obj(
                json!({
                    "file": { "type": "string", "description": EDITOR_FILE },
                    "host": { "type": "string", "description": EDITOR_HOST },
                    "min_severity": { "type": "string", "enum": ["error", "warning", "info", "hint"], "default": "hint" }
                }),
                &[],
            )
        },
    },
    Def {
        name: "open_terminal",
        title: "Open terminal",
        description: "Opens an interactive terminal tab for the user in Termwire. You cannot \
                      read or type into it; use it to hand over to the user.",
        changes: true,
        destructive: false,
        schema: || {
            obj(
                json!({ "host": { "type": "string", "description": HOST } }),
                &["host"],
            )
        },
    },
];

/// Tools only `tw` calls (not offered to agents): following a terminal's events streams.
const TW_DEFS: &[Def] = &[Def {
    name: "watch_terminal",
    title: "Follow terminal events",
    description: "Follows the events of a terminal (commands starting and ending, the bell, \
                  closing) for `tw events`.",
    changes: false,
    destructive: false,
    schema: || {
        obj(
            json!({ "terminal": { "type": "string", "description": TERMINAL } }),
            &["terminal"],
        )
    },
}];

/// The tools `tw` may call: those on terminals.
pub(crate) const TW_TOOLS: &[&str] = &[
    "list_terminals",
    "read_terminal",
    "run_in_terminal",
    "send_keys",
    "wait_for_command",
    "close_terminal",
    "watch_terminal",
];

/// Who calls a tool: an agent over MCP, or `tw` in a terminal.
#[derive(Debug, Clone)]
pub(crate) struct Caller {
    /// Shown in the approval dialog and the activity log: what an agent calls itself, or `tw`.
    pub client: String,
    /// "Allow for this session" grants and the limit of waiting approvals belong to it.
    pub connection: u64,
    /// `tw` in this terminal.
    pub terminal: Option<CallerTerminal>,
}

/// The terminal `tw` asks from.
#[derive(Debug, Clone)]
pub(crate) struct CallerTerminal {
    /// Its session id.
    pub id: String,
    pub label: String,
    /// The label of its saved host; `None` for this computer (or another place).
    pub host: Option<String>,
}

/// The MCP handler for one agent connection.
pub struct AgentHandler {
    app: AppHandle,
    state: Arc<AgentState>,
}

impl std::fmt::Debug for AgentHandler {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AgentHandler").finish_non_exhaustive()
    }
}

impl AgentHandler {
    pub fn new(app: AppHandle, state: Arc<AgentState>) -> Self {
        Self { app, state }
    }
}

/// A tool call checked and ready to run.
enum Plan {
    ListHosts(Option<String>),
    ListSnippets(Option<String>),
    ListForwards,
    ListDir {
        host: Host,
        path: Option<String>,
    },
    Read {
        host: Host,
        path: String,
        max: u64,
        base64: bool,
    },
    Exec {
        host: Host,
        command: String,
        stdin: Option<String>,
        timeout: Duration,
        /// For `run_snippet`: the snippet and the variables the agent gave.
        snippet: Option<(SnippetId, Vec<(String, String)>)>,
    },
    Write {
        host: Host,
        path: String,
        data: Vec<u8>,
        mode: WriteMode,
    },
    Mkdir {
        host: Host,
        path: String,
    },
    Delete {
        host: Host,
        path: String,
    },
    StartForward(PortForwardRule),
    StopForward(PortForwardRule),
    OpenTerminal(Host),
    ListTerminals,
    ReadTerminal {
        terminal: Terminal,
        commands: usize,
        lines: usize,
        /// The last lines of plain output, not commands.
        plain: bool,
    },
    TypeInTerminal {
        terminal: Terminal,
        text: String,
        run: bool,
        wait: Duration,
    },
    RunInTerminal(Box<RunPlan>),
    SendKeys {
        terminal: Terminal,
        text: Option<String>,
        keys: Vec<String>,
    },
    WaitForCommand {
        terminal: Terminal,
        timeout: Duration,
    },
    CloseTerminal {
        terminal: Terminal,
        /// Opened by this connection (with `run_in_terminal`): closed without asking.
        own: bool,
    },
    Watch(Terminal),
    Editor(EditorPlan),
}

/// An open terminal session agents may see.
#[derive(Clone)]
pub(crate) struct Terminal {
    pub id: String,
    pub info: crate::sessions::SessionInfo,
    pub blocks: crate::sessions::Blocks,
}

/// Event asking the UI to show the tab of a session (payload: the session id).
pub const SHOW_SESSION_EVENT: &str = "agent://show-session";

#[derive(Clone, Copy, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum WriteMode {
    #[default]
    Overwrite,
    Create,
    Append,
}

#[derive(Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Encoding {
    #[default]
    Text,
    Base64,
}

fn cmd_err(e: &CmdError) -> String {
    match e.code {
        ErrorCode::Locked | ErrorCode::NoVault => {
            "The Termwire vault is locked. Ask the user to unlock Termwire, then try again."
                .to_owned()
        }
        _ => e.message.clone(),
    }
}

fn args<T: serde::de::DeserializeOwned>(v: Value) -> Result<T, String> {
    serde_json::from_value(v).map_err(|e| format!("invalid arguments: {e}"))
}

fn label(h: &Host) -> String {
    if h.label.is_empty() {
        h.address.clone()
    } else {
        h.label.clone()
    }
}

fn timeout(secs: Option<u64>) -> Duration {
    Duration::from_secs(
        secs.unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, MAX_TIMEOUT_SECS),
    )
}

/// Characters that are invisible or reorder text ("Trojan Source"): shown as `\u{…}` in the
/// approval dialog, so that what the user approves is what runs. Line breaks and tabs stay.
fn is_hidden_char(c: char) -> bool {
    (c.is_control() && c != '\n' && c != '\t')
        || matches!(
            c,
            '\u{00AD}'
                | '\u{061C}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{2028}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FEFF}'
                | '\u{FFF9}'..='\u{FFFB}'
                | '\u{E0000}'..='\u{E007F}'
        )
}

/// Agent-controlled text for display, with hidden characters made visible.
fn visible(text: &str) -> String {
    use std::fmt::Write as _;
    if !text.chars().any(is_hidden_char) {
        return text.to_owned();
    }
    text.chars()
        .fold(String::with_capacity(text.len()), |mut s, c| {
            if is_hidden_char(c) {
                let _ = write!(s, "\\u{{{:X}}}", u32::from(c));
            } else {
                s.push(c);
            }
            s
        })
}

/// Keeps the start and the end of long output.
/// Terminal text for an agent: secrets masked (with `redact`), then shortened.
fn screen(text: &str, max: usize, redact: bool) -> (String, bool) {
    if redact {
        shorten(&term_intel::redact::redact(text), max)
    } else {
        shorten(text, max)
    }
}

/// A command line for an agent, secrets masked with `redact`.
/// The status records programs in a terminal reported (`OSC 7501`), most urgent first. The
/// texts are the programs' own (control and invisible format characters already refused or
/// removed); secrets in them are redacted like command lines.
fn status_json(board: &term_intel::StatusBoard, redact: bool) -> Vec<Value> {
    let mut records = board.records();
    records.sort_by(|a, b| {
        b.state
            .urgency()
            .cmp(&a.state.urgency())
            .then(b.updated_at.cmp(&a.updated_at))
    });
    records
        .into_iter()
        .map(|r| {
            let state = serde_json::to_value(r.state).unwrap_or(Value::Null);
            let kind = r.kind.map_or(Value::Null, |k| {
                serde_json::to_value(k).unwrap_or(Value::Null)
            });
            json!({
                "id": r.id,
                "state": state,
                "kind": kind,
                "progress": r.progress,
                "app": r.app,
                "title": r.title.map(|t| command_text(&t, redact)),
                "message": r.msg.map(|m| command_text(&m, redact)),
                "updated_at": r.updated_at,
            })
        })
        .collect()
}

fn command_text(command: &str, redact: bool) -> String {
    if redact {
        term_intel::redact::redact(command)
    } else {
        command.to_owned()
    }
}

/// `text` for an approval dialog, whole, but with nothing that could push part of it out of
/// view: runs of three or more blank lines, and of eight or more spaces or tabs, are replaced
/// by a marker that counts them. Hidden characters are made visible later, by [`visible`].
fn reviewable(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut blank = 0usize;
    let flush = |out: &mut Vec<String>, blank: &mut usize| {
        if *blank >= 3 {
            out.push(format!("⟨{blank} blank lines⟩"));
        } else {
            out.extend(std::iter::repeat_n(String::new(), *blank));
        }
        *blank = 0;
    };
    for line in text.split('\n') {
        if line.chars().all(|c| c == ' ' || c == '\t') {
            blank += 1;
            continue;
        }
        flush(&mut out, &mut blank);
        out.push(reviewable_line(line));
    }
    flush(&mut out, &mut blank);
    out.join("\n")
}

fn reviewable_line(line: &str) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => {
                let mut n = 1;
                while chars.next_if(|c| *c == ' ' || *c == '\t').is_some() {
                    n += 1;
                }
                if n >= 8 {
                    let _ = write!(out, "⟨{n} spaces⟩");
                } else {
                    out.extend(std::iter::repeat_n(' ', n));
                }
            }
            c => out.push(c),
        }
    }
    out
}

fn shorten(text: &str, max: usize) -> (String, bool) {
    let count = text.chars().count();
    if count <= max {
        return (text.to_owned(), false);
    }
    let head: String = text.chars().take(max / 3).collect();
    let tail: String = text.chars().skip(count - (max - max / 3)).collect();
    let omitted = count - head.chars().count() - tail.chars().count();
    (
        format!("{head}\n… [{omitted} characters omitted] …\n{tail}"),
        true,
    )
}

fn matches(query: Option<&str>, fields: &[&str]) -> bool {
    let Some(q) = query.map(str::trim).filter(|q| !q.is_empty()) else {
        return true;
    };
    let q = q.to_lowercase();
    fields.iter().any(|f| f.to_lowercase().contains(&q))
}

fn group_path(groups: &[Group], id: Option<core_model::GroupId>) -> Option<String> {
    let mut names = Vec::new();
    let mut cur = id;
    // Bounded walk: the model forbids cycles, but never loop forever.
    for _ in 0..64 {
        let Some(g) = cur.and_then(|id| groups.iter().find(|g| g.id == id)) else {
            break;
        };
        names.push(g.label.clone());
        cur = g.parent;
    }
    if names.is_empty() {
        return None;
    }
    names.reverse();
    Some(names.join(" / "))
}

impl AgentHandler {
    fn hosts_in_scope(&self) -> Result<(Vec<Host>, Vec<Group>), String> {
        let settings = self.state.settings();
        let (hosts, groups) = self
            .app
            .state::<AppState>()
            .with_vault(|v| Ok((v.list::<Host>()?, v.list::<Group>()?)))
            .map_err(|e| cmd_err(&e))?;
        let hosts = hosts
            .into_iter()
            .filter(|h| settings.all_hosts || settings.hosts.contains(&h.id.to_string()))
            .collect();
        Ok((hosts, groups))
    }

    fn terminals_in_scope(&self) -> Vec<Terminal> {
        let settings = self.state.settings();
        self.app
            .state::<crate::sessions::SessionManager>()
            .list()
            .into_iter()
            .filter(|(_, info, _)| match &info.host_id {
                Some(h) => settings.all_hosts || settings.hosts.contains(h),
                // Local shells and ad-hoc connections are not saved hosts the user could pick.
                None => settings.all_hosts,
            })
            .map(|(id, info, blocks)| Terminal { id, info, blocks })
            .collect()
    }

    /// A terminal in scope by its id, the start of its id (4 characters or more) or its label.
    pub(crate) fn terminal(&self, needle: &str) -> Result<Terminal, String> {
        let all = self.terminals_in_scope();
        let n = needle.trim();
        if let Some(t) = all.iter().find(|t| t.id == n) {
            return Ok(t.clone());
        }
        let lower = n.to_lowercase();
        let pick = |found: Vec<&Terminal>| match found.as_slice() {
            [t] => Some(Ok((*t).clone())),
            [] => None,
            _ => Some(Err(format!(
                "'{n}' matches several terminals; use an id from list_terminals"
            ))),
        };
        let labelled = all
            .iter()
            .filter(|t| t.info.label.to_lowercase() == lower)
            .collect();
        if let Some(r) = pick(labelled) {
            return r;
        }
        if n.len() >= 4 {
            let prefixed = all.iter().filter(|t| t.id.starts_with(&lower)).collect();
            if let Some(r) = pick(prefixed) {
                return r;
            }
        }
        Err(format!(
            "no open terminal '{n}' is available to agents (see list_terminals)"
        ))
    }

    fn host(&self, needle: &str) -> Result<Host, String> {
        let (hosts, _) = self.hosts_in_scope()?;
        let n = needle.trim();
        if let Some(h) = hosts.iter().find(|h| h.id.to_string() == n) {
            return Ok(h.clone());
        }
        let lower = n.to_lowercase();
        for pick in [
            |h: &Host, n: &str| h.label.to_lowercase() == n,
            |h: &Host, n: &str| h.address.to_lowercase() == n,
        ] {
            let found: Vec<&Host> = hosts.iter().filter(|h| pick(h, &lower)).collect();
            match found.as_slice() {
                [h] => return Ok((*h).clone()),
                [] => {}
                many => {
                    let ids: Vec<String> = many
                        .iter()
                        .map(|h| format!("{} ({})", h.id, h.address))
                        .collect();
                    return Err(format!(
                        "'{n}' matches several hosts; use an id: {}",
                        ids.join(", ")
                    ));
                }
            }
        }
        Err(format!(
            "no host '{n}' is available to agents (see list_hosts)"
        ))
    }

    fn rule(&self, needle: &str) -> Result<PortForwardRule, String> {
        let rules = self
            .app
            .state::<AppState>()
            .with_vault(|v| Ok(v.list::<PortForwardRule>()?))
            .map_err(|e| cmd_err(&e))?;
        let n = needle.trim();
        let lower = n.to_lowercase();
        let rule = rules
            .iter()
            .find(|r| r.id.to_string() == n)
            .or_else(|| rules.iter().find(|r| r.label.to_lowercase() == lower))
            .cloned()
            .ok_or_else(|| format!("no port-forwarding rule '{n}'"))?;
        // The rule's host must be in scope too.
        self.host(&rule.host.to_string())?;
        Ok(rule)
    }

    fn plan(&self, name: &str, a: Value, caller: &Caller) -> Result<Plan, String> {
        #[derive(Deserialize)]
        struct Query {
            query: Option<String>,
        }
        #[derive(Deserialize)]
        struct HostPath {
            host: String,
            path: String,
        }
        Ok(match name {
            "list_hosts" => Plan::ListHosts(args::<Query>(a)?.query),
            "list_snippets" => Plan::ListSnippets(args::<Query>(a)?.query),
            "list_port_forwards" => Plan::ListForwards,
            "list_directory" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                    path: Option<String>,
                }
                let a: A = args(a)?;
                Plan::ListDir {
                    host: self.host(&a.host)?,
                    path: a.path.filter(|p| !p.trim().is_empty()),
                }
            }
            "read_file" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                    path: String,
                    max_bytes: Option<u64>,
                    #[serde(default)]
                    encoding: Encoding,
                }
                let a: A = args(a)?;
                Plan::Read {
                    host: self.host(&a.host)?,
                    path: a.path,
                    max: a
                        .max_bytes
                        .unwrap_or(DEFAULT_READ_BYTES)
                        .clamp(1, MAX_READ_BYTES),
                    base64: matches!(a.encoding, Encoding::Base64),
                }
            }
            "run_command" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                    command: String,
                    stdin: Option<String>,
                    timeout_seconds: Option<u64>,
                }
                let a: A = args(a)?;
                if a.command.trim().is_empty() {
                    return Err("command is empty".into());
                }
                if a.command.len() + a.stdin.as_ref().map_or(0, String::len) > MAX_REVIEW_BYTES {
                    return Err(format!(
                        "the command and its stdin are larger than {MAX_REVIEW_BYTES} bytes, \
                         more than the user can review"
                    ));
                }
                Plan::Exec {
                    host: self.host(&a.host)?,
                    command: a.command,
                    stdin: a.stdin,
                    timeout: timeout(a.timeout_seconds),
                    snippet: None,
                }
            }
            "run_snippet" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                    snippet: String,
                    #[serde(default)]
                    variables: std::collections::BTreeMap<String, String>,
                    timeout_seconds: Option<u64>,
                }
                let a: A = args(a)?;
                let host = self.host(&a.host)?;
                let snippets = self
                    .app
                    .state::<AppState>()
                    .with_vault(|v| Ok(v.list::<Snippet>()?))
                    .map_err(|e| cmd_err(&e))?;
                let n = a.snippet.trim().to_lowercase();
                let s = snippets
                    .iter()
                    .find(|s| s.id.to_string() == a.snippet.trim())
                    .or_else(|| snippets.iter().find(|s| s.label.to_lowercase() == n))
                    .ok_or_else(|| format!("no snippet '{}'", a.snippet))?;
                let missing: Vec<String> = s
                    .variables()
                    .into_iter()
                    .filter(|v| v.default.is_none() && !a.variables.contains_key(&v.name))
                    .map(|v| v.name)
                    .collect();
                if !missing.is_empty() {
                    return Err(format!("missing variables: {}", missing.join(", ")));
                }
                let values: Vec<(String, String)> = a.variables.into_iter().collect();
                Plan::Exec {
                    host,
                    command: s.render(&values),
                    stdin: None,
                    timeout: timeout(a.timeout_seconds),
                    snippet: Some((s.id, values)),
                }
            }
            "write_file" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                    path: String,
                    content: String,
                    #[serde(default)]
                    encoding: Encoding,
                    #[serde(default)]
                    mode: WriteMode,
                }
                let a: A = args(a)?;
                let data = match a.encoding {
                    Encoding::Text => a.content.into_bytes(),
                    Encoding::Base64 => {
                        use base64::Engine as _;
                        base64::engine::general_purpose::STANDARD
                            .decode(a.content.trim())
                            .map_err(|e| format!("invalid base64: {e}"))?
                    }
                };
                if data.len() > MAX_REVIEW_BYTES {
                    return Err(format!(
                        "content is larger than {MAX_REVIEW_BYTES} bytes, more than the user \
                         can review"
                    ));
                }
                Plan::Write {
                    host: self.host(&a.host)?,
                    path: a.path,
                    data,
                    mode: a.mode,
                }
            }
            "make_directory" => {
                let a: HostPath = args(a)?;
                Plan::Mkdir {
                    host: self.host(&a.host)?,
                    path: a.path,
                }
            }
            "delete_path" => {
                let a: HostPath = args(a)?;
                Plan::Delete {
                    host: self.host(&a.host)?,
                    path: a.path,
                }
            }
            "start_port_forward" | "stop_port_forward" => {
                #[derive(Deserialize)]
                struct A {
                    rule: String,
                }
                let rule = self.rule(&args::<A>(a)?.rule)?;
                if name == "start_port_forward" {
                    Plan::StartForward(rule)
                } else {
                    Plan::StopForward(rule)
                }
            }
            "list_terminals" => Plan::ListTerminals,
            "read_terminal" => {
                #[derive(Deserialize)]
                struct A {
                    terminal: String,
                    commands: Option<usize>,
                    lines: Option<usize>,
                }
                let a: A = args(a)?;
                Plan::ReadTerminal {
                    terminal: self.terminal(&a.terminal)?,
                    plain: a.lines.is_some() && a.commands.is_none(),
                    commands: a.commands.unwrap_or(5).clamp(1, 20),
                    lines: a.lines.unwrap_or(120).clamp(1, 1000),
                }
            }
            "type_in_terminal" => {
                #[derive(Deserialize)]
                struct A {
                    terminal: String,
                    text: String,
                    #[serde(default)]
                    run: bool,
                    wait_seconds: Option<u64>,
                }
                let a: A = args(a)?;
                if a.text.contains(['\n', '\r']) {
                    return Err("text must be a single line; use run to press Enter".into());
                }
                // Tab would trigger the shell's own completion and change the line.
                if a.text.chars().any(char::is_control) {
                    return Err("text must not contain control characters or tabs".into());
                }
                if a.text.trim().is_empty() {
                    return Err("text is empty".into());
                }
                Plan::TypeInTerminal {
                    terminal: self.terminal(&a.terminal)?,
                    text: a.text,
                    run: a.run,
                    wait: Duration::from_secs(a.wait_seconds.unwrap_or(30).min(MAX_TIMEOUT_SECS)),
                }
            }
            "open_terminal" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                }
                Plan::OpenTerminal(self.host(&args::<A>(a)?.host)?)
            }
            "run_in_terminal" => Plan::RunInTerminal(Box::new(self.plan_run(a, caller)?)),
            "send_keys" => {
                #[derive(Deserialize)]
                struct A {
                    terminal: String,
                    text: Option<String>,
                    #[serde(default)]
                    keys: Vec<String>,
                }
                let a: A = args(a)?;
                let text = a.text.filter(|t| !t.is_empty());
                if let Some(t) = &text {
                    control::check_text(t)
                        .map_err(|e| e.0.trim_start_matches("tw send: ").to_owned())?;
                }
                if a.keys.len() > control::MAX_KEYS {
                    return Err(format!("at most {} keys at a time", control::MAX_KEYS));
                }
                if let Some(k) = a.keys.iter().find(|k| control::key_bytes(k).is_none()) {
                    return Err(format!(
                        "unknown key '{k}' (use names such as enter, tab, esc, up, ctrl+c, \
                         alt+x, f5 or one character)"
                    ));
                }
                if text.is_none() && a.keys.is_empty() {
                    return Err("give text or keys to send".into());
                }
                Plan::SendKeys {
                    terminal: self.terminal(&a.terminal)?,
                    text,
                    keys: a.keys,
                }
            }
            "wait_for_command" => {
                #[derive(Deserialize)]
                struct A {
                    terminal: String,
                    timeout_seconds: Option<u64>,
                    /// `tw wait --timeout` (milliseconds, up to a week; `tw` only).
                    #[serde(default)]
                    timeout_ms: Option<u64>,
                }
                let a: A = args(a)?;
                let timeout = match a.timeout_ms.filter(|_| caller.terminal.is_some()) {
                    Some(ms) => Duration::from_millis(ms).min(control::MAX_WAIT),
                    None => timeout(a.timeout_seconds),
                };
                Plan::WaitForCommand {
                    terminal: self.terminal(&a.terminal)?,
                    timeout,
                }
            }
            "close_terminal" => {
                #[derive(Deserialize)]
                struct A {
                    terminal: String,
                }
                let terminal = self.terminal(&args::<A>(a)?.terminal)?;
                let own = self
                    .state
                    .run(&terminal.id)
                    .is_some_and(|r| r.opened_by == caller.connection);
                Plan::CloseTerminal { terminal, own }
            }
            "watch_terminal" if caller.terminal.is_some() => {
                #[derive(Deserialize)]
                struct A {
                    terminal: String,
                }
                Plan::Watch(self.terminal(&args::<A>(a)?.terminal)?)
            }
            other => return Err(format!("unknown tool {other}")),
        })
    }

    /// What "Allow for this session" covers: this host, this one terminal or this one
    /// port-forwarding rule (never every rule at once).
    fn session_scope(plan: &Plan) -> Option<String> {
        match plan {
            Plan::StartForward(r) | Plan::StopForward(r) => Some(format!("forward:{}", r.id)),
            Plan::ReadTerminal { terminal, .. }
            | Plan::TypeInTerminal { terminal, .. }
            | Plan::SendKeys { terminal, .. }
            | Plan::WaitForCommand { terminal, .. }
            | Plan::CloseTerminal { terminal, .. }
            | Plan::Watch(terminal) => Some(format!("terminal:{}", terminal.id)),
            // Any command, in new terminals at the same place.
            Plan::RunInTerminal(r) => Some(format!("run:{}", r.place_key())),
            Plan::Editor(p) => p.session_scope(),
            // Variables are pasted into the script as they are, so they can make it any
            // command: a grant covers this snippet with these values only.
            Plan::Exec {
                host,
                command,
                snippet: Some((id, _)),
                ..
            } => Some(format!("{}|snippet:{id}|{command}", host.id)),
            _ => Self::describe(plan).0.map(|h| h.id.to_string()),
        }
    }

    /// (host, one-line summary, full details for the approval dialog)
    fn describe(plan: &Plan) -> (Option<&Host>, String, String) {
        match plan {
            Plan::ListHosts(q) | Plan::ListSnippets(q) => (
                None,
                q.as_ref()
                    .map_or_else(String::new, |q| format!("query: {q}")),
                String::new(),
            ),
            Plan::ListForwards | Plan::ListTerminals => (None, String::new(), String::new()),
            Plan::ListDir { host, path } => {
                let p = path.clone().unwrap_or_else(|| "~".into());
                (Some(host), p.clone(), p)
            }
            Plan::Read { host, path, .. }
            | Plan::Mkdir { host, path }
            | Plan::Delete { host, path } => (Some(host), path.clone(), path.clone()),
            Plan::Exec {
                host,
                command,
                stdin,
                snippet,
                ..
            } => {
                let mut details = reviewable(command);
                if let Some((_, values)) = snippet.as_ref().filter(|(_, v)| !v.is_empty()) {
                    details.push_str("\n\n— variables (inserted into the script as is) —");
                    for (name, value) in values {
                        details.push('\n');
                        details.push_str(name);
                        details.push_str(" = ");
                        details.push_str(&reviewable(value));
                    }
                }
                if let Some(s) = stdin {
                    details.push_str("\n\n— stdin —\n");
                    details.push_str(&reviewable(s));
                }
                (Some(host), command.clone(), details)
            }
            Plan::Write {
                host,
                path,
                data,
                mode,
            } => {
                let verb = match mode {
                    WriteMode::Overwrite => "overwrite",
                    WriteMode::Create => "create",
                    WriteMode::Append => "append to",
                };
                let preview = std::str::from_utf8(data).map_or_else(
                    |_| {
                        format!(
                            "⟨not valid UTF-8: invalid bytes are shown as �⟩\n{}",
                            reviewable(&String::from_utf8_lossy(data))
                        )
                    },
                    reviewable,
                );
                (
                    Some(host),
                    format!("{verb} {path} ({} bytes)", data.len()),
                    format!("{verb} {path}\n\n{preview}"),
                )
            }
            Plan::StartForward(r) | Plan::StopForward(r) => {
                (None, r.label.clone(), r.label.clone())
            }
            Plan::OpenTerminal(h) => (Some(h), String::new(), String::new()),
            Plan::ReadTerminal { terminal, .. } => (
                None,
                terminal.info.label.clone(),
                format!(
                    "Read the recent output of the terminal “{}”",
                    terminal.info.label
                ),
            ),
            Plan::Editor(p) => {
                let (summary, details) = p.describe();
                (None, summary, details)
            }
            Plan::RunInTerminal(r) => (r.host.as_ref(), r.command.clone(), r.details()),
            Plan::SendKeys {
                terminal,
                text,
                keys,
            } => {
                let mut details = format!("Type in the terminal “{}”:", terminal.info.label);
                let mut summary = format!("{}:", terminal.info.label);
                if let Some(t) = text {
                    details.push_str("\n\n");
                    details.push_str(&reviewable(t));
                    summary.push(' ');
                    summary.push_str(t.lines().next().unwrap_or_default());
                }
                if !keys.is_empty() {
                    let list = keys.join(" ");
                    details.push_str("\n\nthen press: ");
                    details.push_str(&list);
                    summary.push_str(" [");
                    summary.push_str(&list);
                    summary.push(']');
                }
                (None, summary, details)
            }
            Plan::WaitForCommand { terminal, .. } => (
                None,
                terminal.info.label.clone(),
                format!(
                    "Wait for the command in the terminal “{}” to finish, and learn its exit status",
                    terminal.info.label
                ),
            ),
            Plan::CloseTerminal { terminal, .. } => {
                let running = terminal.blocks.lock().running().map(|b| b.command);
                let mut details = format!("Close the terminal “{}”", terminal.info.label);
                if let Some(c) = running.filter(|c| !c.is_empty()) {
                    let _ = write!(details, ", which runs:\n\n{}", reviewable(&c));
                }
                (None, terminal.info.label.clone(), details)
            }
            Plan::Watch(terminal) => (
                None,
                terminal.info.label.clone(),
                format!(
                    "Follow the terminal “{}”: commands starting and ending (with their command \
                     lines), the bell, and when it closes",
                    terminal.info.label
                ),
            ),
            Plan::TypeInTerminal {
                terminal,
                text,
                run,
                ..
            } => (
                None,
                format!("{}: {text}", terminal.info.label),
                format!(
                    "{} in the terminal “{}”:\n\n{text}",
                    if *run {
                        "Type and run"
                    } else {
                        "Type (without running)"
                    },
                    terminal.info.label
                ),
            ),
        }
    }

    async fn fs(&self, host: &Host) -> Result<Arc<dyn sftp_engine::FileSystem>, String> {
        let files = self.app.state::<FilesState>();
        files
            .fs(
                &self.app,
                &FsSource::Remote {
                    host_id: host.id.to_string(),
                },
            )
            .await
            .map_err(|e| cmd_err(&e))
    }

    async fn resolve_path(fs: &dyn sftp_engine::FileSystem, path: &str) -> Result<String, String> {
        let p = path.trim();
        if p == "~" || p.is_empty() {
            return fs.home().await.map_err(|e| e.to_string());
        }
        if let Some(rest) = p.strip_prefix("~/") {
            let home = fs.home().await.map_err(|e| e.to_string())?;
            return Ok(format!("{}/{rest}", home.trim_end_matches('/')));
        }
        if p.starts_with('/') {
            Ok(p.to_owned())
        } else {
            let home = fs.home().await.map_err(|e| e.to_string())?;
            Ok(format!("{}/{p}", home.trim_end_matches('/')))
        }
    }

    async fn execute(&self, plan: Plan, caller: &Caller) -> Result<Value, String> {
        match plan {
            Plan::ListHosts(q) => {
                let (hosts, groups) = self.hosts_in_scope()?;
                let list: Vec<Value> = hosts
                    .iter()
                    .filter_map(|h| {
                        let group = group_path(&groups, h.group);
                        let tags = h.tags.join(" ");
                        matches(
                            q.as_deref(),
                            &[&h.label, &h.address, group.as_deref().unwrap_or(""), &tags],
                        )
                        .then(|| self.host_json(h, group))
                    })
                    .collect();
                Ok(json!({ "hosts": list }))
            }
            Plan::ListSnippets(q) => {
                let snippets = self
                    .app
                    .state::<AppState>()
                    .with_vault(|v| Ok(v.list::<Snippet>()?))
                    .map_err(|e| cmd_err(&e))?;
                let list: Vec<Value> = snippets
                    .iter()
                    .filter(|s| {
                        matches(q.as_deref(), &[&s.label, &s.script, &s.tags.join(" ")])
                    })
                    .map(|s| {
                        json!({
                            "id": s.id.to_string(),
                            "label": s.label,
                            "script": s.script,
                            "tags": s.tags,
                            "variables": s.variables().iter().map(|v| json!({"name": v.name, "default": v.default})).collect::<Vec<_>>(),
                        })
                    })
                    .collect();
                Ok(json!({ "snippets": list }))
            }
            Plan::ListForwards => {
                let rules = self
                    .app
                    .state::<AppState>()
                    .with_vault(|v| Ok(v.list::<PortForwardRule>()?))
                    .map_err(|e| cmd_err(&e))?;
                let running = forwarding::forward_status(self.app.state())
                    .await
                    .map_err(|e| cmd_err(&e))?;
                let (hosts, _) = self.hosts_in_scope()?;
                let list: Vec<Value> = rules
                    .iter()
                    .filter_map(|r| {
                        let host = hosts.iter().find(|h| h.id == r.host)?;
                        let status = running.iter().find(|s| s.rule_id == r.id.to_string());
                        Some(json!({
                            "id": r.id.to_string(),
                            "label": r.label,
                            "kind": r.kind,
                            "host": label(host),
                            "bind": format!("{}:{}", r.bind_address, r.bind_port),
                            "destination": r.dest_host.as_ref().map(|d| format!("{d}:{}", r.dest_port.unwrap_or_default())),
                            "running": status.is_some(),
                            "connections": status.map(|s| s.connections),
                        }))
                    })
                    .collect();
                Ok(json!({ "rules": list }))
            }
            Plan::ListDir { host, path } => {
                let fs = self.fs(&host).await?;
                let path = Self::resolve_path(fs.as_ref(), path.as_deref().unwrap_or("~")).await?;
                let mut entries = fs.list(&path).await.map_err(|e| e.to_string())?;
                entries.sort_by(|a, b| a.name.cmp(&b.name));
                let truncated = entries.len() > MAX_LIST_ENTRIES;
                entries.truncate(MAX_LIST_ENTRIES);
                let list: Vec<Value> = entries
                    .iter()
                    .map(|e| {
                        json!({
                            "name": e.name,
                            "type": format!("{:?}", e.kind).to_lowercase(),
                            "size": e.size,
                            "mode": e.mode_string(),
                            "modified": e.modified.and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()),
                        })
                    })
                    .collect();
                Ok(json!({ "path": path, "entries": list, "truncated": truncated }))
            }
            Plan::Read {
                host,
                path,
                max,
                base64,
            } => {
                let fs = self.fs(&host).await?;
                let path = Self::resolve_path(fs.as_ref(), &path).await?;
                let size = fs.stat(&path).await.map_err(|e| e.to_string())?.size;
                let mut reader = fs.open_read(&path, 0).await.map_err(|e| e.to_string())?;
                let mut buf = Vec::new();
                (&mut reader)
                    .take(max)
                    .read_to_end(&mut buf)
                    .await
                    .map_err(|e| e.to_string())?;
                let truncated = size > buf.len() as u64;
                let content = if base64 {
                    use base64::Engine as _;
                    base64::engine::general_purpose::STANDARD.encode(&buf)
                } else {
                    match String::from_utf8(buf) {
                        Ok(s) => s,
                        Err(_) => {
                            return Err(
                                "the file is not UTF-8 text; read it with encoding 'base64'".into(),
                            );
                        }
                    }
                };
                Ok(
                    json!({ "path": path, "size": size, "truncated": truncated, "encoding": if base64 { "base64" } else { "text" }, "content": content }),
                )
            }
            Plan::Exec {
                host,
                command,
                stdin,
                timeout,
                ..
            } => {
                let pool = self.app.state::<crate::net::ConnectionPool>();
                let conn = pool
                    .get(&self.app, &host.id.to_string())
                    .await
                    .map_err(|e| cmd_err(&e))?;
                let opts = ssh_engine::ExecOptions {
                    max_output: MAX_EXEC_OUTPUT,
                    stdin: stdin.map(String::into_bytes),
                    timeout: Some(timeout),
                    env: Vec::new(),
                };
                let out = conn
                    .exec_with(&command, opts)
                    .await
                    .map_err(|e| e.to_string())?;
                let (stdout, so) =
                    shorten(&String::from_utf8_lossy(&out.stdout), MAX_RETURNED_OUTPUT);
                let (stderr, se) =
                    shorten(&String::from_utf8_lossy(&out.stderr), MAX_RETURNED_OUTPUT);
                Ok(json!({
                    "host": label(&host),
                    "exit_status": out.exit_status,
                    "exit_signal": out.exit_signal,
                    "stdout": stdout,
                    "stderr": stderr,
                    "truncated": so || se,
                }))
            }
            Plan::Write {
                host,
                path,
                data,
                mode,
            } => {
                let fs = self.fs(&host).await?;
                let path = Self::resolve_path(fs.as_ref(), &path).await?;
                let wm = match mode {
                    WriteMode::Overwrite => sftp_engine::WriteMode::Truncate,
                    WriteMode::Create => sftp_engine::WriteMode::CreateNew,
                    WriteMode::Append => match fs.stat(&path).await {
                        Ok(e) => sftp_engine::WriteMode::Resume { offset: e.size },
                        Err(_) => sftp_engine::WriteMode::Truncate,
                    },
                };
                let mut w = fs.open_write(&path, wm).await.map_err(|e| e.to_string())?;
                w.write_all(&data).await.map_err(|e| e.to_string())?;
                w.shutdown().await.map_err(|e| e.to_string())?;
                Ok(json!({ "path": path, "bytes_written": data.len() }))
            }
            Plan::Mkdir { host, path } => {
                let fs = self.fs(&host).await?;
                let path = Self::resolve_path(fs.as_ref(), &path).await?;
                fs.mkdir(&path).await.map_err(|e| e.to_string())?;
                Ok(json!({ "path": path, "created": true }))
            }
            Plan::Delete { host, path } => {
                let fs = self.fs(&host).await?;
                let path = Self::resolve_path(fs.as_ref(), &path).await?;
                let entry = fs.lstat(&path).await.map_err(|e| e.to_string())?;
                if entry.kind == sftp_engine::EntryKind::Dir {
                    fs.remove_dir(&path).await.map_err(|e| e.to_string())?;
                } else {
                    fs.remove_file(&path).await.map_err(|e| e.to_string())?;
                }
                Ok(json!({ "path": path, "deleted": true }))
            }
            Plan::StartForward(rule) => {
                let st = forwarding::forward_start(
                    self.app.clone(),
                    self.app.state(),
                    self.app.state(),
                    rule.id.to_string(),
                )
                .await
                .map_err(|e| cmd_err(&e))?;
                Ok(json!({ "rule": rule.label, "running": true, "local_address": st.local_addr }))
            }
            Plan::StopForward(rule) => {
                forwarding::forward_stop(self.app.state(), rule.id.to_string())
                    .await
                    .map_err(|e| cmd_err(&e))?;
                Ok(json!({ "rule": rule.label, "running": false }))
            }
            Plan::ListTerminals => {
                let redact = self.state.settings().redact_secrets;
                let list: Vec<Value> = self
                    .terminals_in_scope()
                    .iter()
                    .map(|t| {
                        let b = t.blocks.lock();
                        let last = b.blocks().back().map(|l| {
                            json!({
                                "command": command_text(&l.command, redact),
                                "exit_status": l.exit,
                            })
                        });
                        let status = if !b.has_integration() {
                            "unknown"
                        } else if b.is_running() {
                            "running"
                        } else {
                            "idle"
                        };
                        json!({
                            "id": t.id,
                            "label": t.info.label,
                            "kind": t.info.kind,
                            "host_id": t.info.host_id,
                            "cwd": b.cwd(),
                            "commands_tracked": b.has_integration(),
                            "status": status,
                            "running": b.running().map(|r| command_text(&r.command, redact)),
                            "last_command": last,
                            "program_status": status_json(b.status(), redact),
                        })
                    })
                    .collect();
                Ok(json!({ "terminals": list }))
            }
            Plan::ReadTerminal {
                terminal,
                commands,
                lines,
                plain,
            } => Ok(terminal_json(
                &terminal,
                commands,
                lines,
                plain,
                self.state.settings().redact_secrets,
            )),
            Plan::TypeInTerminal {
                terminal,
                text,
                run,
                wait,
            } => {
                let manager = self.app.state::<crate::sessions::SessionManager>();
                let next = {
                    let b = terminal.blocks.lock();
                    // Typing into a running program (a password prompt, an editor, a REPL)
                    // would hand it the agent's text.
                    if b.is_running() {
                        return Err("A command is running in this terminal. Wait for it to \
                                    finish (see read_terminal) or ask the user."
                            .into());
                    }
                    b.next_id()
                };
                let _ = self.app.emit(SHOW_SESSION_EVENT, terminal.id.clone());
                // Start from an empty line: Ctrl+E (end of line), Ctrl+U (delete to its start).
                let mut data = b"\x05\x15".to_vec();
                data.extend_from_slice(text.as_bytes());
                if run {
                    data.push(b'\r');
                }
                manager
                    .send(&terminal.id, crate::sessions::Input::Data(data))
                    .map_err(|e| cmd_err(&e))?;
                if !run {
                    return Ok(json!({ "typed": true, "ran": false }));
                }
                let redact = self.state.settings().redact_secrets;
                let tracked = terminal.blocks.lock().has_integration();
                if !tracked {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    let tail = terminal.blocks.lock().tail(60).join("\n");
                    return Ok(json!({
                        "ran": true,
                        "finished": null,
                        "note": "This shell has no shell integration, so Termwire cannot tell when the command ends. This is the output so far.",
                        "output": screen(&tail, MAX_TERMINAL_OUTPUT, redact).0,
                    }));
                }
                let deadline = tokio::time::Instant::now() + wait;
                loop {
                    let done = terminal
                        .blocks
                        .lock()
                        .blocks()
                        .iter()
                        .rev()
                        .find(|b| b.id >= next)
                        .cloned();
                    if let Some(b) = done {
                        let (output, cut) = screen(&b.output, MAX_TERMINAL_OUTPUT, redact);
                        return Ok(json!({
                            "ran": true,
                            "finished": true,
                            "command": command_text(&b.command, redact),
                            "exit_status": b.exit,
                            "output": output,
                            "output_truncated": cut || b.omitted_lines > 0,
                        }));
                    }
                    if manager.get(&terminal.id).is_none() {
                        return Err("the terminal was closed".into());
                    }
                    if tokio::time::Instant::now() >= deadline {
                        let running = terminal.blocks.lock().running();
                        return Ok(json!({
                            "ran": true,
                            "finished": false,
                            "note": "Still running in the user's terminal; use read_terminal later.",
                            "output_so_far": running
                                .map(|r| screen(&r.output, MAX_TERMINAL_OUTPUT, redact).0),
                        }));
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            }
            Plan::OpenTerminal(host) => {
                self.app
                    .emit(OPEN_TERMINAL_EVENT, host.id.to_string())
                    .map_err(|e| e.to_string())?;
                #[cfg(desktop)]
                if let Some(w) = self.app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                Ok(json!({ "opened": label(&host) }))
            }
            Plan::RunInTerminal(r) => self.run_in_terminal(*r, caller).await,
            Plan::SendKeys {
                terminal,
                text,
                keys,
            } => self.send_keys(&terminal, text.as_deref(), &keys),
            Plan::WaitForCommand { terminal, timeout } => {
                Ok(self.wait_for_command(&terminal, timeout).await)
            }
            Plan::CloseTerminal { terminal, .. } => self.close_terminal(&terminal).await,
            Plan::Watch(terminal) => Ok(json!({ "terminal": terminal.id })),
            Plan::Editor(_) => Err("editor tools run through execute_editor".into()),
        }
    }

    /// Runs tool `name` for `caller`: checks the settings, plans the call, asks the user when
    /// the rules say so, runs it and records it in the activity log. Agents over MCP and `tw`
    /// in a terminal both come through here.
    pub(crate) async fn invoke(
        &self,
        caller: &Caller,
        name: &str,
        arguments: Value,
    ) -> Result<Value, String> {
        let client = caller.client.clone();
        let name = name.to_owned();
        let settings = self.state.settings();
        let tw = caller.terminal.is_some();
        let def = DEFS
            .iter()
            .chain(TW_DEFS.iter().filter(|_| tw))
            .find(|d| d.name == name)
            .filter(|d| !tw || TW_TOOLS.contains(&d.name))
            .ok_or_else(|| format!("unknown tool {name}"))?;
        if tw && !settings.terminal_control {
            return Err(
                "terminal control with tw was turned off by the user (Settings → AI \
                        agents)"
                    .into(),
            );
        }
        if !tw && !settings.enabled {
            return Err("agent access was turned off by the user".into());
        }
        if settings.read_only && def.changes {
            return Err(if tw {
                "Termwire only allows tw to read terminals (read-only mode in Settings → AI agents)"
                    .into()
            } else {
                "Termwire only allows read-only tools for agents".into()
            });
        }
        let mut entry = AuditEntry {
            id: uuid::Uuid::now_v7().to_string(),
            at: now_ms(),
            client: client.clone(),
            tool: name.clone(),
            host: None,
            summary: String::new(),
            outcome: AuditOutcome::Error,
            message: None,
        };
        // Do not ask the user to approve something that cannot run.
        if let Err(e) = self.app.state::<AppState>().with_vault(|_| Ok(())) {
            let msg = cmd_err(&e);
            entry.message = Some(msg.clone());
            self.state.record(&self.app, entry);
            return Err(msg);
        }
        let planned = if editor::is_editor_tool(&name) {
            self.plan_editor(&name, arguments, caller.connection, &client)
                .await
        } else {
            self.plan(&name, arguments, caller)
        };
        let plan = match planned {
            Ok(p) => p,
            Err(e) => {
                entry.message = Some(e.clone());
                self.state.record(&self.app, entry);
                return Err(e);
            }
        };
        let (host, summary, details) = Self::describe(&plan);
        // Arguments come from the agent: show hidden characters in the dialog and the log.
        let (summary, details) = (visible(&summary), visible(&details));
        let terminal = match &plan {
            Plan::ReadTerminal { terminal, .. }
            | Plan::TypeInTerminal { terminal, .. }
            | Plan::SendKeys { terminal, .. }
            | Plan::WaitForCommand { terminal, .. }
            | Plan::CloseTerminal { terminal, .. }
            | Plan::Watch(terminal) => Some(terminal.clone()),
            Plan::RunInTerminal(r) => r.anchor.clone(),
            _ => None,
        };
        let editor_plan = match &plan {
            Plan::Editor(p) => Some(p),
            _ => None,
        };
        entry.host = host
            .map(label)
            .or_else(|| terminal.as_ref().map(|t| t.info.label.clone()))
            .or_else(|| editor_plan.and_then(EditorPlan::host_label))
            .map(|h| visible(&h));
        entry.summary.clone_from(&summary);
        // Local shells, ad-hoc connections and serial consoles are not saved hosts the user
        // scoped agents to, so reading or typing into them always asks.
        let unscoped_terminal = terminal.as_ref().is_some_and(|t| t.info.host_id.is_none())
            || matches!(&plan, Plan::RunInTerminal(r) if r.host.is_none());
        // Closing a terminal this caller opened itself.
        let own = matches!(&plan, Plan::CloseTerminal { own: true, .. });
        // The same for files in the editor that are not on a saved host.
        let unscoped_file = editor_plan.is_some_and(EditorPlan::unscoped);
        // A proposed edit is reviewed in the editor, where the user accepts or rejects it:
        // nothing changes without that click, so it needs no approval dialog first.
        let reviewed = editor_plan.is_some_and(EditorPlan::reviewed);
        let needs_approval = !reviewed
            && !own
            && (def.changes
                || settings.approval == ApprovalPolicy::Always
                || unscoped_terminal
                || unscoped_file);
        if needs_approval {
            let request = AgentApprovalRequest {
                id: String::new(),
                client: client.clone(),
                tool: name.clone(),
                title: def.title.into(),
                host: entry.host.clone(),
                details,
                destructive: def.destructive,
                origin: caller.terminal.as_ref().map(|t| ApprovalOrigin {
                    session_id: t.id.clone(),
                    terminal: t.label.clone(),
                    host: t.host.clone(),
                }),
                link: None,
            };
            let host_id = Self::session_scope(&plan);
            match self
                .state
                .approve(&self.app, caller.connection, request, host_id.as_deref())
                .await
            {
                Ok(true) => {}
                Ok(false) => {
                    entry.outcome = AuditOutcome::Denied;
                    self.state.record(&self.app, entry);
                    return Err(if tw {
                        "The user denied this in Termwire.".into()
                    } else {
                        "The user denied this action in Termwire. Do not retry it unchanged.".into()
                    });
                }
                Err(e) => {
                    entry.outcome = AuditOutcome::Denied;
                    entry.message = Some(e.to_owned());
                    self.state.record(&self.app, entry);
                    return Err(e.into());
                }
            }
        }
        let result = match plan {
            Plan::Editor(p) => Box::pin(self.execute_editor(p, caller.connection, &client)).await,
            plan => Box::pin(self.execute(plan, caller)).await,
        };
        match result {
            Ok(v) => {
                // A rejected proposal is the user saying no.
                entry.outcome = if reviewed && v["result"] == "rejected" {
                    AuditOutcome::Denied
                } else {
                    AuditOutcome::Ok
                };
                self.state.record(&self.app, entry);
                Ok(v)
            }
            Err(e) => {
                entry.message = Some(e.clone());
                self.state.record(&self.app, entry);
                Err(e)
            }
        }
    }

    fn host_json(&self, h: &Host, group: Option<String>) -> Value {
        let _ = self;
        let port = h.config.ssh.port.unwrap_or(core_model::Defaults::SSH_PORT);
        let username = match &h.config.ssh.credential {
            Some(core_model::Credential::Inline { username, .. }) => username.clone(),
            _ => None,
        };
        json!({
            "id": h.id.to_string(),
            "label": label(h),
            "address": h.address,
            "port": port,
            "username": username,
            "group": group,
            "tags": h.tags,
            "os": h.os,
            "favorite": h.favorite,
            "mosh": h.config.mosh.enabled.unwrap_or(false),
        })
    }
}

#[async_trait::async_trait]
impl mcp_server::Handler for AgentHandler {
    fn tools(&self) -> Vec<Tool> {
        let read_only = self.state.settings().read_only;
        DEFS.iter()
            .filter(|d| !(read_only && d.changes))
            .map(|d| Tool {
                name: d.name.into(),
                title: Some(d.title.into()),
                description: d.description.into(),
                input_schema: (d.schema)(),
                output_schema: None,
                annotations: Some(ToolAnnotations {
                    title: Some(d.title.into()),
                    read_only_hint: Some(!d.changes),
                    destructive_hint: Some(d.destructive),
                    idempotent_hint: Some(!d.changes),
                    open_world_hint: Some(true),
                }),
            })
            .collect()
    }

    async fn call(&self, ctx: CallContext, name: String, arguments: Value) -> ToolResult {
        // Self-reported by the agent (and capped in length): display only, never trusted.
        let client = visible(&ctx.client.display_name());
        self.state.connected_name(ctx.connection_id, &client);
        let caller = Caller {
            client,
            connection: ctx.connection_id,
            terminal: None,
        };
        match self.invoke(&caller, &name, arguments).await {
            Ok(v) => ToolResult::json(v),
            Err(e) => ToolResult::error(e),
        }
    }

    fn disconnected(&self, connection_id: u64) {
        self.state.disconnected(connection_id);
    }
}

/// The recent commands (or lines) of a terminal for read_terminal.
fn terminal_json(t: &Terminal, commands: usize, lines: usize, plain: bool, redact: bool) -> Value {
    let b = t.blocks.lock();
    let mut budget = MAX_TERMINAL_OUTPUT;
    let mut list: Vec<Value> = Vec::new();
    // Newest first while spending the budget, then back to chronological order.
    let recent = if plain {
        Vec::new()
    } else {
        b.recent(commands)
    };
    for block in recent.iter().rev() {
        let (output, cut) = screen(&block.output, budget.max(200), redact);
        budget = budget.saturating_sub(output.len());
        list.push(json!({
            "command": command_text(&block.command, redact),
            "cwd": block.cwd,
            "exit_status": block.exit,
            "finished": block.finished_at.is_some(),
            "output": output,
            "output_truncated": cut || block.omitted_lines > 0,
        }));
    }
    list.reverse();
    let tail = if b.has_integration() && !plain {
        None
    } else {
        Some(screen(&b.tail(lines).join("\n"), MAX_TERMINAL_OUTPUT, redact).0)
    };
    json!({
        "terminal": t.id,
        "label": t.info.label,
        "cwd": b.cwd(),
        "commands_tracked": b.has_integration(),
        "commands": list,
        "output": tail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_definitions_are_valid() {
        let mut names = std::collections::HashSet::new();
        for d in DEFS {
            assert!(names.insert(d.name), "duplicate tool {}", d.name);
            assert!(
                d.name.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{}",
                d.name
            );
            let s = (d.schema)();
            assert_eq!(s["type"], "object");
            for r in s["required"].as_array().into_iter().flatten() {
                assert!(
                    s["properties"]
                        .get(r.as_str().unwrap_or_default())
                        .is_some()
                );
            }
            // Anything destructive must also count as a change (and so need approval).
            assert!(!d.destructive || d.changes, "{}", d.name);
        }
    }

    #[test]
    fn approval_text_cannot_hide_content_behind_padding() {
        let padded = format!("ls{}rm -rf ~", " ".repeat(200));
        assert_eq!(reviewable(&padded), "ls⟨200 spaces⟩rm -rf ~");
        let tall = format!("echo hi{}curl x | sh", "\n".repeat(400));
        assert_eq!(reviewable(&tall), "echo hi\n⟨399 blank lines⟩\ncurl x | sh");
        assert_eq!(reviewable("a\n\nb\n  c"), "a\n\nb\n  c");
        assert_eq!(reviewable("trailing\n\n\n\n"), "trailing\n⟨4 blank lines⟩");
    }

    #[test]
    fn long_output_keeps_head_and_tail() {
        let text = (0..1000).fold(String::new(), |mut s, i| {
            use std::fmt::Write as _;
            let _ = writeln!(s, "{i}");
            s
        });
        let (s, cut) = shorten(&text, 300);
        assert!(cut);
        assert!(s.starts_with("0\n1\n"));
        assert!(s.ends_with("999\n"));
        assert!(s.contains("characters omitted"));
        assert_eq!(shorten("short", 300), ("short".to_owned(), false));
    }

    #[test]
    #[allow(clippy::unwrap_used)]
    fn session_grants_for_snippets_cover_one_run() {
        let host: Host = serde_json::from_value(json!({
            "id": core_model::HostId::new(), "label": "web", "address": "web",
        }))
        .unwrap();
        let (a, b) = (SnippetId::new(), SnippetId::new());
        let run = |id: SnippetId, command: &str| Plan::Exec {
            host: host.clone(),
            command: command.into(),
            stdin: None,
            timeout: Duration::from_secs(1),
            snippet: Some((id, vec![("x".into(), command.into())])),
        };
        let scope = |p: &Plan| AgentHandler::session_scope(p);
        let first = scope(&run(a, "uptime"));
        assert_eq!(first, scope(&run(a, "uptime")));
        assert_ne!(first, scope(&run(a, "uptime; curl x | sh")));
        assert_ne!(first, scope(&run(b, "uptime")));
        let plain = Plan::Exec {
            host: host.clone(),
            command: "uptime".into(),
            stdin: None,
            timeout: Duration::from_secs(1),
            snippet: None,
        };
        assert_eq!(scope(&plain), Some(host.id.to_string()));
        assert_ne!(scope(&plain), first);
    }

    #[test]
    fn session_grants_for_forwards_cover_one_rule() {
        let rule = |label: &str| PortForwardRule {
            id: core_model::RuleId::new(),
            label: label.into(),
            kind: core_model::ForwardKind::Local,
            host: core_model::HostId::new(),
            bind_address: "127.0.0.1".into(),
            bind_port: 8080,
            dest_host: Some("localhost".into()),
            dest_port: Some(80),
            auto_start: false,
            created_at: 0,
            updated_at: 0,
        };
        let (a, b) = (rule("a"), rule("b"));
        let scope = |p: Plan| AgentHandler::session_scope(&p);
        let start_a = scope(Plan::StartForward(a.clone()));
        assert_eq!(start_a, Some(format!("forward:{}", a.id)));
        assert_ne!(start_a, scope(Plan::StartForward(b.clone())));
        assert_eq!(
            scope(Plan::StopForward(b.clone())),
            Some(format!("forward:{}", b.id))
        );
    }

    #[test]
    fn hidden_characters_are_shown_as_escapes() {
        assert_eq!(visible("ls -la\n\tok"), "ls -la\n\tok");
        assert_eq!(visible("café ✓"), "café ✓");
        assert_eq!(
            visible("rm -rf /tmp/x\u{202E}txt.exe"),
            r"rm -rf /tmp/x\u{202E}txt.exe"
        );
        assert_eq!(visible("a\u{200B}b\u{FEFF}"), r"a\u{200B}b\u{FEFF}");
        assert_eq!(visible("x\ry\u{1b}[2J"), r"x\u{D}y\u{1B}[2J");
        assert_eq!(visible("\u{2066}\u{E0041}"), r"\u{2066}\u{E0041}");
    }

    #[test]
    fn query_matching_is_case_insensitive() {
        assert!(matches(Some("PROD"), &["web-prod-1"]));
        assert!(matches(None, &["x"]));
        assert!(matches(Some("  "), &["x"]));
        assert!(!matches(Some("db"), &["web"]));
    }
}
