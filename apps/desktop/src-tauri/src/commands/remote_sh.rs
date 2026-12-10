// SPDX-License-Identifier: GPL-3.0-or-later
//! Running programs where a file source's files are (git, search): on the host's SSH
//! connection, a terminal session's own one, or in a container. Scripts are written to `sh -s`
//! on stdin, whatever the login shell is, and every user string in them is a single-quoted
//! word.

use crate::commands::files::FsSource;
use crate::error::CmdResult;
pub(crate) use container_engine::exec::quote::{sh_quote, sh_words};
use container_engine::exec::{Exec, SshExec};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// Where programs run for `source`: the host's pooled connection (connecting if needed), a
/// terminal session's own one or a container. `None` on this device and for sessions without
/// a connection.
pub(crate) async fn exec(app: &AppHandle, source: &FsSource) -> CmdResult<Option<Arc<dyn Exec>>> {
    Ok(match source {
        FsSource::Local => None,
        FsSource::Remote { host_id } => {
            let pool = app.state::<crate::net::ConnectionPool>();
            let conn = pool.get(app, host_id).await?;
            Some(Arc::new(SshExec::new(conn)))
        }
        FsSource::Session { session_id } => app
            .state::<crate::commands::complete::CompletionState>()
            .session_exec(session_id),
        FsSource::Container { place, container } => {
            Some(crate::commands::containers::container_exec(app, place, container).await?)
        }
    })
}

/// `sh -s`: a shell reading its script from stdin.
pub(crate) fn sh_s() -> Vec<String> {
    vec!["sh".to_owned(), "-s".to_owned()]
}
