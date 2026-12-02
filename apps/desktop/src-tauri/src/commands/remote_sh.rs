// SPDX-License-Identifier: GPL-3.0-or-later
//! Running programs on hosts and in terminal sessions over the SSH connection a file source
//! already uses (git, search): which connection that is, and POSIX quoting for the `sh`
//! scripts sent to it. Scripts are written to `sh -s` on stdin, whatever the login shell is,
//! and every user string in them is a single-quoted word.

use crate::commands::files::FsSource;
use crate::error::CmdResult;
use tauri::{AppHandle, Manager};

/// Quotes `s` as one word for a POSIX shell (no expansion of any kind happens inside).
pub(crate) fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// `args` as a command line of quoted words.
pub(crate) fn sh_words<S: AsRef<str>>(args: &[S]) -> String {
    args.iter()
        .map(|a| sh_quote(a.as_ref()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// The SSH connection of `source`: the host's pooled connection (connecting if needed) or a
/// terminal session's own one. `None` on this device and for sessions without a connection.
pub(crate) async fn connection(
    app: &AppHandle,
    source: &FsSource,
) -> CmdResult<Option<ssh_engine::Connection>> {
    Ok(match source {
        FsSource::Local => None,
        FsSource::Remote { host_id } => {
            let pool = app.state::<crate::net::ConnectionPool>();
            Some(pool.get(app, host_id).await?)
        }
        FsSource::Session { session_id } => app
            .state::<crate::commands::complete::CompletionState>()
            .session_conn(session_id),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_words() {
        assert_eq!(sh_quote(""), "''");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(sh_words(&["a b", "$x"]), "'a b' '$x'");
    }

    #[test]
    fn quoted_words_reach_the_program_unchanged() {
        if cfg!(windows) || !std::path::Path::new("/bin/sh").exists() {
            return;
        }
        let hostile = [
            "$(echo pwned)",
            "`echo pwned`",
            "'; echo pwned; '",
            "a\nb",
            "\\'\"$HOME*",
            "-n",
        ];
        let script = format!("printf '%s\\0' {}\n", sh_words(&hostile));
        let out = std::process::Command::new("/bin/sh")
            .args(["-c", &script])
            .output()
            .expect("sh runs");
        let words: Vec<&[u8]> = out.stdout.split(|&b| b == 0).collect();
        let expected: Vec<&[u8]> = hostile.iter().map(|s| s.as_bytes()).collect();
        assert_eq!(&words[..hostile.len()], &expected[..]);
    }
}
