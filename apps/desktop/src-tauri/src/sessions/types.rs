// SPDX-License-Identifier: GPL-3.0-or-later
//! IPC types for interactive terminal sessions.

use serde::{Deserialize, Serialize};
use specta::Type;

/// What to connect to.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionTarget {
    /// A saved host (protocol and settings come from the vault).
    #[serde(rename_all = "camelCase")]
    Host { host_id: String },
    /// An ad-hoc `user@host:port` connection from the omnibox.
    Quick {
        host: String,
        port: Option<u16>,
        username: Option<String>,
    },
    /// A local shell (desktop only).
    #[serde(rename_all = "camelCase")]
    Local {
        /// Directory to start in (e.g. that of the tab it was opened from). Ignored unless it
        /// is an existing directory; the home directory is used otherwise. A start directory
        /// of the profile wins.
        #[serde(default)]
        cwd: Option<String>,
        /// Terminal profile to start (Settings → Terminal → Profiles); missing or unknown:
        /// the default profile, else the system shell.
        #[serde(default)]
        profile_id: Option<String>,
        /// Runs this program instead of the configured shell (`termwire -e …`).
        #[serde(default)]
        command: Option<LocalCommand>,
        /// Attaches to this terminal of the session host (the id a `hosted` event gave)
        /// instead of starting one; fails with `notFound` if it has ended.
        #[serde(default)]
        attach: Option<String>,
    },
    /// A shell in (or the logs of) a Docker or Podman container or a Kubernetes pod, on this
    /// device (desktop only) or on a saved host over SSH.
    Container {
        place: crate::commands::containers::ContainerPlace,
        container: container_engine::ContainerRef,
        #[serde(default)]
        action: ContainerAction,
    },
    /// A serial port.
    #[serde(rename_all = "camelCase")]
    Serial {
        path: String,
        baud_rate: u32,
        data_bits: u8,
        stop_bits: u8,
        parity: String,
        flow_control: String,
    },
}

/// What a container terminal shows.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ContainerAction {
    /// A shell in it.
    Shell {
        /// The shell to run (`bash`, `/bin/zsh`); `None`: the best one the container has.
        #[serde(default)]
        shell: Option<String>,
    },
    /// Its logs, followed as they are written (from the last lines on).
    Logs,
}

impl Default for ContainerAction {
    fn default() -> Self {
        Self::Shell { shell: None }
    }
}

/// A program for a local terminal to run in place of the shell.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalCommand {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Extra environment variables.
    #[serde(default)]
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenSessionRequest {
    pub target: SessionTarget,
    pub cols: u16,
    pub rows: u16,
    /// The terminal is the one `tw run` or an agent's `run_in_terminal` asked for: the
    /// request id of its `agent://run-terminal` event.
    #[serde(default)]
    pub control: Option<String>,
}

/// A keyboard-interactive / password prompt line.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PromptLine {
    pub text: String,
    pub echo: bool,
}

/// Who wrote an auth prompt's text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PromptOrigin {
    /// Termwire itself (password, key passphrase, security key PIN, agent confirmation).
    Local,
    /// The server (keyboard-interactive): shown as the server's text, never as Termwire's.
    Server,
    /// A program Termwire runs (git or ssh asking for a password, a passphrase or whether
    /// to trust a host key): shown as that program's text, never as Termwire's.
    Program,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HostKeyStatus {
    Unknown,
    Changed,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SessionPhase {
    Connecting,
    Connected,
}

/// Events streamed from the core to a terminal tab.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    /// Terminal output, base64 encoded (batched).
    Output {
        data: String,
    },
    Status {
        status: SessionPhase,
    },
    Banner {
        message: String,
    },
    /// Sent first: the nonce the shell integration scripts append to the command lines they
    /// report (`OSC 633 ; E ; cmd ; nonce`). Command lines without it are not trusted.
    ShellNonce {
        nonce: String,
    },
    /// Sent once connected (SSH and Mosh): whether to ask about, load or leave out shell
    /// integration in this session's shell (the host's setting).
    ShellIntegration {
        mode: core_model::ShellIntegrationMode,
    },
    /// The program to run again when this terminal is reopened (a program registered with
    /// `OSC 7577`, see [`term_intel::resume`]); `None` once there is none. Sent when it changes.
    ProgramResume {
        program: Option<ResumeProgram>,
    },
    /// Sent before `status` (local terminals): the terminal runs in the session host, under
    /// this id, and keeps running there when the app quits or the vault locks; `reattached`
    /// when the tab attached to it again (its screen follows as output).
    #[serde(rename_all = "camelCase")]
    Hosted {
        hosted_id: String,
        reattached: bool,
        /// How many bytes of the output that follows draw the terminal's screen and scrollback
        /// again (reattached): shown, but not news (no detected ports, triggers or unread mark).
        screen: u32,
    },
    /// Sent once connected (SSH): the host's "Resume programs" setting, `None` for the app's.
    ResumeMode {
        mode: Option<core_model::ProgramResumeMode>,
    },
    #[serde(rename_all = "camelCase")]
    HostKey {
        prompt_id: String,
        host: String,
        port: u16,
        key_type: String,
        fingerprint: String,
        randomart: Option<String>,
        status: HostKeyStatus,
        previous_fingerprints: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    Auth {
        prompt_id: String,
        target: String,
        origin: PromptOrigin,
        name: String,
        instructions: String,
        prompts: Vec<PromptLine>,
    },
    /// The status records programs in the session reported (`OSC 7501`, `OSC 9;4`), all of
    /// them, each time they change (at most every 100 ms). `version` grows with each change
    /// (wrapping): a snapshot older than one already shown is stale.
    ProgramStatus {
        version: u32,
        records: Vec<ProgramStatusRecord>,
    },
    /// A command sent to the background started in a hidden shell of its own, next to this
    /// terminal's (see `sessions::jobs`).
    JobStarted {
        job: super::jobs::JobInfo,
    },
    /// What a background block wrote, base64 encoded (batched): the output of its own hidden
    /// terminal, which is the size of this one.
    JobOutput {
        id: String,
        data: String,
    },
    /// A background block ended, with its exit status if known (`stopped`: it was asked to).
    JobEnded {
        id: String,
        code: Option<i32>,
        stopped: bool,
    },
    /// The session ended. `reason` is `"network"` for recoverable network failures.
    Closed {
        reason: Option<String>,
        error: bool,
    },
}

/// What a program reports it is doing (see `term_intel::status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProgramState {
    Idle,
    Working,
    /// Waiting for the user.
    Blocked,
    /// Finished, not seen yet.
    Done,
    /// Failed, not seen yet.
    Error,
}

/// What a blocked program waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BlockedKind {
    Permission,
    Question,
    Auth,
}

/// One program's status in a terminal. Every text comes from the program: it holds no control
/// characters and no invisible format characters, and is shown as plain text only.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProgramStatusRecord {
    /// Slash-separated path (`build/test`); empty for the root record.
    pub id: String,
    pub state: ProgramState,
    pub kind: Option<BlockedKind>,
    /// 0–100.
    pub progress: Option<u8>,
    /// Stable program id (`claude-code`), inherited from the closest ancestor.
    pub app: Option<String>,
    pub title: Option<String>,
    pub msg: Option<String>,
    /// Unix milliseconds.
    pub updated_at: f64,
}

impl From<term_intel::StatusRecord> for ProgramStatusRecord {
    fn from(r: term_intel::StatusRecord) -> Self {
        use term_intel::status as s;
        Self {
            id: r.id,
            state: match r.state {
                s::ProgramState::Idle => ProgramState::Idle,
                s::ProgramState::Working => ProgramState::Working,
                s::ProgramState::Blocked => ProgramState::Blocked,
                s::ProgramState::Done => ProgramState::Done,
                s::ProgramState::Error => ProgramState::Error,
            },
            kind: r.kind.map(|k| match k {
                s::BlockedKind::Permission => BlockedKind::Permission,
                s::BlockedKind::Question => BlockedKind::Question,
                s::BlockedKind::Auth => BlockedKind::Auth,
            }),
            progress: r.progress,
            app: r.app,
            title: r.title,
            msg: r.msg,
            updated_at: r.updated_at as f64,
        }
    }
}

/// The status records of a session at one version (see [`SessionEvent::ProgramStatus`]).
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProgramStatusSnapshot {
    pub version: u32,
    pub records: Vec<ProgramStatusRecord>,
}

impl ProgramStatusSnapshot {
    /// The records of `board` now.
    pub fn of(board: &term_intel::StatusBoard) -> Self {
        Self {
            version: board.version() as u32,
            records: board.records().into_iter().map(Into::into).collect(),
        }
    }
}

/// A program to run again in a reopened terminal: the command it registered (`OSC 7577`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResumeProgram {
    /// A bare program name or an absolute path, then its arguments (one literal each).
    pub argv: Vec<String>,
    /// The absolute directory to run it in, if the program named one.
    pub cwd: Option<String>,
    /// It was the terminal's first process (a profile that runs it in place of a shell), so
    /// it is started as the first process again rather than typed at the shell's prompt.
    pub first: bool,
}

/// The user's answer to a prompt.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PromptResponse {
    HostKey {
        accept: bool,
        remember: bool,
    },
    /// `None` cancels authentication.
    Auth {
        answers: Option<Vec<String>>,
    },
}

impl Drop for PromptResponse {
    fn drop(&mut self) {
        if let Self::Auth {
            answers: Some(answers),
        } = self
        {
            for a in answers.iter_mut() {
                zeroize::Zeroize::zeroize(a);
            }
        }
    }
}
