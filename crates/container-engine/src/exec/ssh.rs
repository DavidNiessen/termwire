// SPDX-License-Identifier: GPL-3.0-or-later
//! Programs run on a host over an SSH connection.

use super::quote::sh_words;
use super::{Events, EventsInner, Exec, ExecError, ExecOptions, Output, Stream};
use async_trait::async_trait;
use std::sync::Arc;

/// Programs run on the server of an SSH connection (a new channel each, no PTY).
///
/// The server reads the command through the user's login shell, so every word is quoted
/// ([`sh_words`]). That holds for POSIX shells and fish; csh-family login shells cannot take a
/// line break inside quotes, so a word with one does not reach the program intact there.
#[derive(Debug, Clone)]
pub struct SshExec {
    conn: ssh_engine::Connection,
}

impl SshExec {
    #[must_use]
    pub fn new(conn: ssh_engine::Connection) -> Self {
        Self { conn }
    }

    /// The connection programs run over.
    #[must_use]
    pub fn connection(&self) -> &ssh_engine::Connection {
        &self.conn
    }
}

#[async_trait]
impl Exec for SshExec {
    fn key(&self) -> String {
        format!("ssh:{}", self.conn.id())
    }

    fn is_closed(&self) -> bool {
        self.conn.is_closed()
    }

    async fn output(&self, argv: &[String], opts: ExecOptions) -> Result<Output, ExecError> {
        Ok(self.conn.exec_with(&sh_words(argv), opts).await?)
    }

    async fn events(&self, argv: &[String], stdin: Option<&[u8]>) -> Result<Events, ExecError> {
        let events = self.conn.exec_events(&sh_words(argv), stdin).await?;
        Ok(Events(EventsInner::Ssh(events)))
    }

    async fn stream(&self, argv: &[String]) -> Result<Stream, ExecError> {
        let stream = self.conn.exec_stream(&sh_words(argv)).await?;
        let stderr = stream.stderr_reader();
        Ok(Stream {
            io: Box::new(stream),
            stderr: Arc::new(stderr),
        })
    }
}
