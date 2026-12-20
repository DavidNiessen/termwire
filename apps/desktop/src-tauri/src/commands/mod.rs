// SPDX-License-Identifier: GPL-3.0-or-later
pub mod agent;
pub mod ai;
pub mod archive;
pub mod archive_read;
pub mod complete;
pub mod containers;
pub mod data;
pub mod discover;
pub mod editor;
pub mod entities;
pub mod files;
pub mod fonts;
pub mod forwarding;
pub mod git;
pub mod github;
pub mod keys;
pub mod launch;
pub mod logs;
pub mod ordered;
pub mod platform;
pub mod ports;
pub mod quick;
pub mod remote_sh;
pub mod runbooks;
pub mod search;
pub mod search_remote;
pub mod sessions;
pub mod sync;
pub mod update;
pub mod vault;

use crate::error::{CmdError, CmdResult};
use crate::state::AppState;
use tauri::{AppHandle, Manager};

/// Runs `f` on a blocking thread with the app state. A command that is not `async` runs on
/// the main thread, which draws every window: vault reads and writes (SQLite, decryption),
/// file I/O and process spawns go through here instead. Commands that must keep the order the
/// UI sent them in (vault records, settings) run on [`ordered`]'s queue instead.
pub async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&AppState) -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    run_blocking(move || f(&app.state::<AppState>())).await
}

/// [`blocking`] without the app state.
pub async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
}
