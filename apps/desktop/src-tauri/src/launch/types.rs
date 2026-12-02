// SPDX-License-Identifier: GPL-3.0-or-later
//! IPC types for tabs requested from outside the app and for the OS integration settings.

use serde::{Deserialize, Serialize};
use specta::Type;

/// A tab another program asked for: from the command line (`termwire -e htop`), a second
/// launch forwarded to the running app, an `ssh://` link, or a file opened in Finder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LaunchRequest {
    /// A local terminal: the configured shell, or `program` with `args` when given.
    Local {
        program: Option<String>,
        args: Vec<String>,
        /// Directory to start in (absolute, existed when the request was made).
        cwd: Option<String>,
        /// Tab title (`--title`).
        title: Option<String>,
        /// Ask before running `program`: it is a script downloaded from the internet.
        confirm: bool,
    },
    /// An SSH connection from an `ssh://` URL: a saved host with this address, else a quick
    /// connection. Nothing from the URL is ever run on the server.
    Ssh {
        host: String,
        port: Option<u16>,
        username: Option<String>,
    },
    /// A file (or folder) on this device to open in the editor (`termwire open notes.md:12`).
    Open {
        /// Absolute path; existed when the request was made.
        path: String,
        line: Option<u32>,
        column: Option<u32>,
        /// `termwire --wait`: a marker file in the temp folder that the app deletes once the
        /// file is closed again; the waiting process ends then.
        wait: Option<String>,
    },
}

/// One way of making Termwire the app the OS opens for terminals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum OsIntegration {
    /// Linux: first choice of `xdg-terminal-exec` (`~/.config/xdg-terminals.list`).
    DefaultTerminal,
    /// `ssh://` links open in Termwire.
    SshLinks,
    /// Windows: "Open in Termwire" in the Explorer context menu of folders.
    ContextMenu,
    /// Windows: `termwire` in Run (Win+R) and `start termwire` (App Paths).
    AppPaths,
    /// macOS: `.command`, `.tool` and `.sh` files open in Termwire.
    ScriptFiles,
}

/// State of one integration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OsIntegrationState {
    pub id: OsIntegration,
    /// Termwire's registration is in place.
    pub enabled: bool,
    /// Whether the OS actually picks Termwire, when that can be told apart from `enabled`
    /// (e.g. another app was chosen as the default for `ssh://` in the OS settings).
    pub is_default: Option<bool>,
}

/// What the "Default terminal" settings show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DefaultTerminalStatus {
    /// Integrations this OS supports, in display order. Empty on mobile.
    pub integrations: Vec<OsIntegrationState>,
    /// The OS has a settings page where the user finishes the choice (Windows: Default apps).
    pub has_os_settings: bool,
}

/// A group of file types Termwire can open (Settings → Editor → Open files with Termwire), or
/// the Windows context menu entry for every file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FileAssociation {
    /// Plain text, logs and source code.
    Text,
    /// Markdown.
    Markdown,
    /// JSON, YAML, TOML, XML, INI, CSV and other data and config files.
    Data,
    /// PNG, JPEG, GIF, WebP, SVG and other images.
    Images,
    /// Video and audio.
    Media,
    /// PDF documents.
    Pdf,
    /// Windows: "Open with Termwire" in the Explorer context menu of every file.
    OpenWithMenu,
}

/// State of one file association.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileAssociationState {
    pub id: FileAssociation,
    /// Termwire's registration is in place.
    pub enabled: bool,
    /// Whether the OS actually opens these files with Termwire, when that can be told apart
    /// from `enabled` (another app is still the choice in the OS settings).
    pub is_default: Option<bool>,
}

/// What the "Open files with Termwire" settings show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileAssociationsStatus {
    /// Associations this OS supports, in display order. Empty on mobile.
    pub associations: Vec<FileAssociationState>,
    /// The OS has a settings page where the user finishes the choice (Windows: Default apps).
    pub has_os_settings: bool,
}
