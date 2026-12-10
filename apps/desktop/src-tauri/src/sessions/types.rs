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
    /// The session ended. `reason` is `"network"` for recoverable network failures.
    Closed {
        reason: Option<String>,
        error: bool,
    },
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
