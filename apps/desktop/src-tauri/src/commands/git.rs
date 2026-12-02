// SPDX-License-Identifier: GPL-3.0-or-later
//! Git for the editor: the branch and changed files of the repository a folder is in
//! ([`git_status`]), a file's committed, staged or older text for comparisons
//! ([`git_original`], [`git_original_at`]), who changed which line ([`git_blame`]) and a file's
//! history ([`git_log_file`]); and the few writes the Changes view offers: staging
//! ([`git_stage`], [`git_unstage`]), discarding ([`git_discard`]) and committing ([`git_commit`]).
//!
//! Git runs as the `git` program: on this device as a child process, on hosts (and terminal
//! sessions) over an exec channel of the existing SSH connection. A repository is someone
//! else's code, so git is run so that nothing in it can execute: no fsmonitor, hooks, pager,
//! clean/smudge filters, textconv or diff drivers, no network (lazy fetches of partial clones),
//! no prompts, no optional locks (the index is only written by the commands that stage, unstage,
//! discard and commit), and an environment without the variables that would point git
//! elsewhere. User strings are never passed as options: paths go after `-C`, after `--` (as
//! literal pathspecs: `*` or `:(…)` in a name mean nothing) or inside a `<rev>:<path>`
//! argument; a commit message goes to `git commit -F -` on stdin. Every call has a time limit
//! and reads a limited amount of output.
//!
//! The writes keep these rules, and add some:
//! - Hooks never run: `core.hooksPath=/dev/null` and `--no-verify`; a repository that sets up
//!   hooks in its configuration (`hook.*`, newer git) is refused rather than trusted.
//! - Filters stay off. Staging or discarding a file whose attributes name a configured filter
//!   driver (Git LFS and the like) is refused: with the driver turned off git would store or
//!   write the wrong content.
//! - Untracked files are deleted only by [`git_discard`] (`git clean` of exactly those paths,
//!   never ignored files), which the UI asks to confirm.
//! - No automatic maintenance (`gc.auto=0`, `maintenance.auto=false`) and no editor
//!   (`core.editor=false`) after a commit.
//! - Commit signing: the user's choice to sign (`commit.gpgSign`, `gpg.format`, the key) still
//!   applies, but the programs git runs for it (`gpg.program`, `gpg.ssh.program`,
//!   `gpg.x509.program`, `gpg.ssh.defaultKeyCommand`) are taken only from the user's own (global)
//!   and the system's configuration, never from the repository's. Git cannot ask for a
//!   passphrase here (no terminal); when signing needs one that no agent provides, the commit
//!   fails with an error that says so, and nothing is committed unsigned.

use crate::commands::files::FsSource;
use crate::commands::remote_sh::{self, sh_quote};
use crate::error::{CmdError, CmdResult, ErrorCode};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::AppHandle;

/// Most bytes of `git status` output read (larger repositories are cut off).
const MAX_STATUS_OUTPUT: usize = 8 * 1024 * 1024;
/// Most changed files reported (the IPC message stays small).
const MAX_FILES: usize = 5_000;
/// Largest original text returned (the UI refuses IPC messages over 8 MiB).
const MAX_ORIGINAL: usize = 4 * 1024 * 1024;
/// Most bytes of small outputs (`rev-parse`, `config`).
const MAX_SMALL_OUTPUT: usize = 256 * 1024;
/// Most bytes of stderr kept (diagnostics only).
const MAX_STDERR: usize = 16 * 1024;
/// Most bytes of `git blame` and `git log` output read.
const MAX_HISTORY_OUTPUT: usize = 4 * 1024 * 1024;
/// Most lines one [`git_blame`] call covers.
const MAX_BLAME_LINES: u32 = 5_000;
/// Most commits [`git_log_file`] lists.
const MAX_LOG: u32 = 500;
/// Most paths one write command takes.
const MAX_PATHS: usize = 10_000;
/// Most bytes of paths on one git command line (Windows allows 32K characters in all): more
/// paths are handled in several calls.
const PATHS_PER_CALL: usize = 16 * 1024;
/// Longest commit message.
const MAX_MESSAGE: usize = 64 * 1024;
const LOCAL_TIMEOUT: Duration = Duration::from_secs(15);
const REMOTE_TIMEOUT: Duration = Duration::from_secs(20);
/// For writes (staging large files, a commit waiting for a signing agent).
const SLOW_TIMEOUT: Duration = Duration::from_secs(60);

/// What happened to a file, in the index (staged) or in the working tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitChange {
    Modified,
    TypeChanged,
    Added,
    Deleted,
    Renamed,
    Copied,
    Untracked,
    Conflicted,
}

/// A changed file of a repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    /// Relative to the repository root, with `/` separators. Untracked folders end in `/`.
    pub path: String,
    /// Where a renamed or copied file came from.
    pub orig_path: Option<String>,
    /// The change staged in the index (against `HEAD`).
    pub staged: Option<GitChange>,
    /// The change in the working tree (against the index).
    pub unstaged: Option<GitChange>,
}

/// The state of the repository a folder is in.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    /// The repository's root folder, spelled like the folder that was asked about.
    pub root: String,
    /// The checked-out branch; `None` when `HEAD` is detached.
    pub branch: Option<String>,
    /// The abbreviated commit `HEAD` is at; `None` before the first commit.
    pub commit: Option<String>,
    /// The branch's upstream (`origin/main`), if it has one.
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub files: Vec<GitFile>,
    /// More files changed than are listed.
    pub truncated: bool,
}

/// Which version of a file [`git_original`] returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitRev {
    /// The last commit.
    Head,
    /// The index (what is staged; the same as `HEAD` for files without staged changes).
    Index,
}

/// One line of [`git_blame`]: the commit that last changed it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitBlameLine {
    /// The line's number in the file (1-based).
    pub line: u32,
    /// The full commit hash (all zeros for a line that is not committed yet).
    pub commit: String,
    pub author: String,
    /// When the author made the change (seconds since 1970).
    pub time: u32,
    /// The first line of the commit message.
    pub summary: String,
    /// The line is not committed yet.
    pub uncommitted: bool,
}

/// A commit of a file's history ([`git_log_file`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitLogEntry {
    /// The full commit hash.
    pub commit: String,
    pub author: String,
    pub email: String,
    /// When the author made the change (seconds since 1970).
    pub time: u32,
    pub subject: String,
    /// Where the file was in this commit, relative to the repository root (it may have been
    /// renamed since).
    pub path: String,
}

// --- Parsing ------------------------------------------------------------------------------------

/// `git status --porcelain=v2 -z --branch`, parsed.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Porcelain {
    pub branch: Option<String>,
    pub oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub files: Vec<GitFile>,
    pub truncated: bool,
}

fn change(c: u8) -> Option<GitChange> {
    match c {
        b'.' | b' ' => None,
        b'T' => Some(GitChange::TypeChanged),
        b'A' => Some(GitChange::Added),
        b'D' => Some(GitChange::Deleted),
        b'R' => Some(GitChange::Renamed),
        b'C' => Some(GitChange::Copied),
        b'U' => Some(GitChange::Conflicted),
        _ => Some(GitChange::Modified),
    }
}

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

/// Parses porcelain v2 output (`-z`). Output cut off by a size limit (`cut`) loses its last,
/// possibly partial, record; at most `max_files` files are kept.
pub(crate) fn parse_porcelain(out: &[u8], cut: bool, max_files: usize) -> Porcelain {
    let mut p = Porcelain::default();
    let mut records: Vec<&[u8]> = out.split(|&b| b == 0).collect();
    // Complete output ends with NUL, so the last piece is empty; in cut output it is partial.
    records.pop();
    p.truncated = cut;
    let mut it = records.into_iter();
    while let Some(rec) = it.next() {
        if rec.is_empty() {
            continue;
        }
        if let Some(header) = rec.strip_prefix(b"# ") {
            let h = text(header);
            let (key, value) = h.split_once(' ').unwrap_or((h.as_str(), ""));
            match key {
                "branch.oid" if value != "(initial)" => p.oid = Some(value.to_owned()),
                "branch.head" if value != "(detached)" => p.branch = Some(value.to_owned()),
                "branch.upstream" => p.upstream = Some(value.to_owned()),
                "branch.ab" => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            p.ahead = n.parse().ok();
                        } else if let Some(n) = part.strip_prefix('-') {
                            p.behind = n.parse().ok();
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = rec[0];
        let file = match kind {
            b'1' | b'2' | b'u' => {
                // Fields before the path: 8 (ordinary), 9 (renamed: + score), 10 (unmerged).
                let fields = match kind {
                    b'1' => 8,
                    b'2' => 9,
                    _ => 10,
                };
                let mut parts = rec.splitn(fields + 1, |&b| b == b' ');
                let xy = parts.nth(1).unwrap_or_default();
                let Some(path) = parts.nth(fields - 2) else {
                    continue;
                };
                // A rename's original path is the next record.
                let orig_path = if kind == b'2' {
                    it.next().map(text)
                } else {
                    None
                };
                let (x, y) = (
                    xy.first().copied().unwrap_or(b'.'),
                    xy.get(1).copied().unwrap_or(b'.'),
                );
                if kind == b'u' {
                    GitFile {
                        path: text(path),
                        orig_path: None,
                        staged: None,
                        unstaged: Some(GitChange::Conflicted),
                    }
                } else {
                    GitFile {
                        path: text(path),
                        orig_path,
                        staged: change(x),
                        unstaged: change(y),
                    }
                }
            }
            b'?' => GitFile {
                path: text(rec.get(2..).unwrap_or_default()),
                orig_path: None,
                staged: None,
                unstaged: Some(GitChange::Untracked),
            },
            _ => continue,
        };
        if p.files.len() >= max_files {
            p.truncated = true;
            break;
        }
        p.files.push(file);
    }
    p
}

/// The names of the filter drivers configured (`git config -z --get-regexp '^filter\.'`).
pub(crate) fn filter_names(out: &[u8]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for rec in out.split(|&b| b == 0) {
        let key = rec.split(|&b| b == b'\n').next().unwrap_or_default();
        let key = text(key);
        let Some(rest) = key.strip_prefix("filter.") else {
            continue;
        };
        let Some((name, _var)) = rest.rsplit_once('.') else {
            continue;
        };
        if !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
    }
    names
}

/// `-c` options that turn the filter drivers `names` into no-ops (git skips empty commands).
fn filter_overrides(names: &[String]) -> CmdResult<Vec<String>> {
    let mut args = Vec::new();
    for name in names {
        // `-c` splits at the first `=`: such a name cannot be overridden, so do not run git.
        if name.contains('=') || name.contains('\n') {
            return Err(CmdError::invalid(
                "the repository configures a filter that cannot be turned off",
            ));
        }
        for var in ["clean", "smudge", "process"] {
            args.push("-c".to_owned());
            args.push(format!("filter.{name}.{var}="));
        }
        args.push("-c".to_owned());
        args.push(format!("filter.{name}.required=false"));
    }
    Ok(args)
}

/// The repository root as the caller spells it: `dir` without the `prefix` folders git
/// reported (`--show-prefix`), so symlinked paths keep their name. `None` when `dir` does not
/// end in those folders.
pub(crate) fn root_of(dir: &str, prefix: &str) -> Option<String> {
    let trimmed = dir.trim_end_matches(['/', '\\']);
    let base = if trimmed.is_empty() { dir } else { trimmed };
    let mut rest = base;
    for part in prefix.split('/').filter(|s| !s.is_empty()).rev() {
        let i = rest.rfind(['/', '\\'])?;
        if &rest[i + 1..] != part {
            return None;
        }
        rest = &rest[..i];
        if rest.is_empty() || rest.ends_with(':') {
            // The file system root (`/`, `C:\`) keeps its separator.
            return Some(base[..=i].to_owned());
        }
    }
    Some(rest.to_owned())
}

/// The folder and file name of `path`.
fn split_path(path: &str) -> Option<(&str, &str)> {
    let i = path.rfind(['/', '\\'])?;
    let name = &path[i + 1..];
    if name.is_empty() {
        return None;
    }
    let dir = &path[..i];
    Some((if dir.is_empty() { &path[..=i] } else { dir }, name))
}

/// The commit hash git uses for lines that are not committed yet.
const NOT_COMMITTED: &str = "0000000000000000000000000000000000000000";

fn is_hex(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parses `git blame --porcelain` output: a header line (`<hash> <orig> <final> [<count>]`)
/// per line, the commit's details after the first line of each commit, then the line's text
/// after a tab.
pub(crate) fn parse_blame(out: &[u8]) -> Vec<GitBlameLine> {
    #[derive(Default)]
    struct Info {
        author: String,
        time: u32,
        summary: String,
    }
    let mut infos: std::collections::HashMap<String, Info> = std::collections::HashMap::new();
    let mut lines = Vec::new();
    // The commit and final line number of the header being read.
    let mut current: Option<(String, u32)> = None;
    for raw in out.split(|&b| b == b'\n') {
        if raw.first() == Some(&b'\t') {
            if let Some((commit, line)) = current.take() {
                let info = infos.get(&commit);
                lines.push(GitBlameLine {
                    line,
                    uncommitted: commit == NOT_COMMITTED,
                    author: info.map(|i| i.author.clone()).unwrap_or_default(),
                    time: info.map_or(0, |i| i.time),
                    summary: info.map(|i| i.summary.clone()).unwrap_or_default(),
                    commit,
                });
            }
            continue;
        }
        let l = text(raw);
        let Some((commit, _)) = &current else {
            let mut parts = l.split(' ');
            if let (Some(hash), Some(_orig), Some(fin)) = (parts.next(), parts.next(), parts.next())
                && hash.len() >= 40
                && is_hex(hash)
                && let Ok(n) = fin.parse::<u32>()
            {
                infos.entry(hash.to_owned()).or_default();
                current = Some((hash.to_owned(), n));
            }
            continue;
        };
        let (key, value) = l.split_once(' ').unwrap_or((l.as_str(), ""));
        let Some(info) = infos.get_mut(commit) else {
            continue;
        };
        match key {
            "author" => value.clone_into(&mut info.author),
            "author-time" => info.time = value.parse().unwrap_or(0),
            "summary" => value.clone_into(&mut info.summary),
            _ => {}
        }
    }
    lines
}

/// The `--format` of [`log_file`]: a record separator, then the fields separated by `\x1f`.
const LOG_FORMAT: &str = "--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s";

/// Parses `git log -z --name-only` output in [`LOG_FORMAT`]: each record is the fields, then
/// the file's name in that commit. A record cut off by the size limit (`cut`) is dropped.
pub(crate) fn parse_log(out: &[u8], cut: bool, fallback_path: &str) -> Vec<GitLogEntry> {
    let mut records: Vec<&[u8]> = out.split(|&b| b == 0x1e).skip(1).collect();
    if cut {
        records.pop();
    }
    let mut entries = Vec::new();
    for rec in records {
        let end = rec
            .iter()
            .position(|&b| b == b'\n' || b == 0)
            .unwrap_or(rec.len());
        let header = text(&rec[..end]);
        let mut f = header.splitn(5, '\x1f');
        let (Some(commit), Some(author), Some(email), Some(time), Some(subject)) =
            (f.next(), f.next(), f.next(), f.next(), f.next())
        else {
            continue;
        };
        if !is_hex(commit) {
            continue;
        }
        let path = rec[end..]
            .split(|&b| b == b'\n' || b == 0)
            .find(|p| !p.is_empty())
            .map_or_else(|| fallback_path.to_owned(), text);
        entries.push(GitLogEntry {
            commit: commit.to_owned(),
            author: author.to_owned(),
            email: email.to_owned(),
            time: time.parse().unwrap_or(0),
            subject: subject.to_owned(),
            path,
        });
    }
    entries
}

/// Parses `git check-attr -z filter` output (`<path>\0filter\0<value>\0`…): the paths with a
/// filter driver, and the driver's name.
pub(crate) fn filtered_paths(out: &[u8]) -> Vec<(String, String)> {
    let parts: Vec<&[u8]> = out.split(|&b| b == 0).collect();
    parts
        .chunks_exact(3)
        .filter_map(|c| {
            let value = text(c[2]);
            (value != "unspecified" && value != "unset" && value != "set")
                .then(|| (text(c[0]), value))
        })
        .collect()
}

/// `git config -z` output (`<key>\n<value>\0`…) as pairs; keys are lower case.
pub(crate) fn config_pairs(out: &[u8]) -> Vec<(String, String)> {
    out.split(|&b| b == 0)
        .filter(|r| !r.is_empty())
        .map(|r| {
            let r = text(r);
            match r.split_once('\n') {
                Some((k, v)) => (k.to_ascii_lowercase(), v.to_owned()),
                None => (r.to_ascii_lowercase(), String::new()),
            }
        })
        .collect()
}

/// `-c` options that pin the programs git runs to sign a commit to the values `user` (the
/// system's, then the user's own configuration) gives them, or git's defaults.
pub(crate) fn signing_overrides(user: &[(String, String)]) -> Vec<String> {
    let get = |key: &str| {
        user.iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
    };
    let program = get("gpg.program").unwrap_or_else(|| "gpg".to_owned());
    let openpgp = get("gpg.openpgp.program").unwrap_or_else(|| program.clone());
    let pinned = [
        ("gpg.program", program),
        ("gpg.openpgp.program", openpgp),
        (
            "gpg.ssh.program",
            get("gpg.ssh.program").unwrap_or_else(|| "ssh-keygen".to_owned()),
        ),
        (
            "gpg.x509.program",
            get("gpg.x509.program").unwrap_or_else(|| "gpgsm".to_owned()),
        ),
        // Empty: none (git then asks for `user.signingKey`).
        (
            "gpg.ssh.defaultKeyCommand",
            get("gpg.ssh.defaultkeycommand").unwrap_or_default(),
        ),
    ];
    pinned
        .into_iter()
        .flat_map(|(k, v)| ["-c".to_owned(), format!("{k}={v}")])
        .collect()
}

/// Checks a path relative to the repository root (`/` separators) and returns it without a
/// trailing `/` (untracked folders). It must stay inside the repository.
pub(crate) fn check_rel(path: &str) -> CmdResult<String> {
    let p = path.strip_suffix('/').unwrap_or(path);
    let bad = p.is_empty()
        || p.len() > 4096
        || p.contains('\0')
        || p.starts_with(['/', '\\'])
        || (p.as_bytes().get(1) == Some(&b':') && p.as_bytes()[0].is_ascii_alphabetic())
        || p.split(['/', '\\'])
            .any(|c| c.is_empty() || c == "." || c == ".." || c.eq_ignore_ascii_case(".git"));
    if bad {
        return Err(CmdError::invalid("invalid path"));
    }
    Ok(p.to_owned())
}

/// Checked, distinct paths for a write command.
fn rel_paths(paths: &[String]) -> CmdResult<Vec<String>> {
    if paths.is_empty() || paths.len() > MAX_PATHS {
        return Err(CmdError::invalid("invalid paths"));
    }
    let mut out: Vec<String> = Vec::with_capacity(paths.len());
    for p in paths {
        let p = check_rel(p)?;
        if !out.contains(&p) {
            out.push(p);
        }
    }
    Ok(out)
}

/// `paths` in groups that fit on one command line.
pub(crate) fn batches(paths: &[String]) -> Vec<&[String]> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut size = 0;
    for (i, p) in paths.iter().enumerate() {
        if i > start && size + p.len() + 1 > PATHS_PER_CALL {
            out.push(&paths[start..i]);
            start = i;
            size = 0;
        }
        size += p.len() + 1;
    }
    if start < paths.len() {
        out.push(&paths[start..]);
    }
    out
}

/// A user-presentable error of a failed git call: its stderr (else stdout), shortened.
fn git_error(what: &str, out: &GitOutput) -> CmdError {
    if out.code.is_none() && !out.cut {
        return CmdError::internal(format!("git {what} was stopped"));
    }
    if out.code == Some(127) && out.stderr.is_empty() {
        return CmdError::new(ErrorCode::Unsupported, "git is not installed there");
    }
    let raw = if out.stderr.iter().all(u8::is_ascii_whitespace) {
        text(&out.stdout)
    } else {
        text(&out.stderr)
    };
    let msg: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("hint:"))
        .take(8)
        .collect();
    let mut msg = msg.join("\n");
    if msg.len() > 2000 {
        let mut end = 2000;
        while !msg.is_char_boundary(end) {
            end -= 1;
        }
        msg.truncate(end);
    }
    if msg.is_empty() {
        CmdError::internal(format!("git {what} failed"))
    } else {
        CmdError::internal(format!("git {what}: {msg}"))
    }
}

// --- Running git --------------------------------------------------------------------------------

/// Options before the subcommand of every git call (see the module documentation).
const HARDENING: &[&str] = &[
    "--no-pager",
    "--no-optional-locks",
    "--literal-pathspecs",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.allow=never",
    "-c",
    "safe.bareRepository=explicit",
    "-c",
    "status.submoduleSummary=false",
    "-c",
    "diff.external=",
    "-c",
    "color.ui=false",
];

/// Variables set for every git call.
const GIT_ENV: &[(&str, &str)] = &[
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_PAGER", "cat"),
    ("PAGER", "cat"),
    ("GCM_INTERACTIVE", "never"),
    ("LC_ALL", "C"),
];

/// Variables of this process passed on to git on this device (everything else is dropped:
/// `GIT_DIR`, `GIT_CONFIG_*`, `GIT_EXTERNAL_DIFF`, `GIT_SSH_COMMAND`…).
const KEPT_ENV: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "XDG_CONFIG_HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    // For signing commits: the agents of gpg and ssh, and a passphrase window.
    "GNUPGHOME",
    "SSH_AUTH_SOCK",
    "XDG_RUNTIME_DIR",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "DBUS_SESSION_BUS_ADDRESS",
];

/// Git variables cleared on hosts before running git (their login environment may set them).
const UNSET_ENV: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_NAMESPACE",
    "GIT_CONFIG",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_NOSYSTEM",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_EXTERNAL_DIFF",
    "GIT_DIFF_OPTS",
    "GIT_EXEC_PATH",
    "GIT_SSH",
    "GIT_SSH_COMMAND",
    "GIT_ASKPASS",
    "SSH_ASKPASS",
    "GIT_EDITOR",
    "GIT_SEQUENCE_EDITOR",
    "GIT_ATTR_SOURCE",
    "GIT_REPLACE_REF_BASE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_SHALLOW_FILE",
    "GIT_TRACE",
    "GIT_TRACE2",
    "GIT_TRACE2_EVENT",
    "GIT_TRACE2_PERF",
    "GIT_TRACE_PACKET",
    "GIT_TRACE_PERFORMANCE",
    "GIT_TRACE_SETUP",
    "GIT_REDIRECT_STDOUT",
    "GIT_REDIRECT_STDERR",
    "GIT_LITERAL_PATHSPECS",
    "GIT_GLOB_PATHSPECS",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
];

/// The output of one git call.
#[derive(Debug, Default)]
struct GitOutput {
    /// Exit code (`None`: killed or no status).
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    /// stdout was longer than allowed and was cut off.
    cut: bool,
}

impl GitOutput {
    fn ok(&self) -> bool {
        self.code == Some(0)
    }
}

/// Where git runs.
pub(crate) enum Runner {
    /// The `git` program on this device.
    Local(PathBuf),
    /// Over an SSH connection (a host or a terminal session).
    Ssh(ssh_engine::Connection),
}

/// The script run on a host for `git <args>` (read by `sh -s`, whatever the login shell is),
/// with `input` on git's stdin.
fn remote_script(args: &[String], input: Option<&str>) -> String {
    use std::fmt::Write as _;
    let mut s = format!("unset {}\n", UNSET_ENV.join(" "));
    for (k, v) in GIT_ENV {
        let _ = writeln!(s, "{k}={}; export {k}", sh_quote(v));
    }
    s.push_str("command -v git >/dev/null 2>&1 || exit 127\n");
    match input {
        // `printf` is built into the shell: the text is one quoted word, never a command line.
        Some(i) => {
            let _ = write!(s, "printf '%s' {} | git", sh_quote(i));
        }
        None => s.push_str("exec git"),
    }
    for a in args {
        s.push(' ');
        s.push_str(&sh_quote(a));
    }
    if input.is_none() {
        s.push_str(" </dev/null");
    }
    s.push('\n');
    s
}

/// Reads `r` to the end, keeping at most `max` bytes; returns whether there was more.
async fn read_capped(
    mut r: impl tokio::io::AsyncRead + Unpin,
    max: usize,
    stop_at_max: bool,
) -> (Vec<u8>, bool) {
    use tokio::io::AsyncReadExt as _;
    let mut out = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut more = false;
    loop {
        match r.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let room = max.saturating_sub(out.len());
                out.extend_from_slice(&buf[..n.min(room)]);
                if n > room {
                    more = true;
                    if stop_at_max {
                        break;
                    }
                }
            }
        }
    }
    (out, more)
}

impl Runner {
    /// Runs `git <HARDENING> <extra> <args>`, keeping at most `max` bytes of stdout.
    async fn git(&self, extra: &[String], args: &[&str], max: usize) -> CmdResult<GitOutput> {
        self.run(extra, args, max, None, false).await
    }

    /// [`Runner::git`] with `input` on stdin, and a longer time limit when `slow`.
    async fn run(
        &self,
        extra: &[String],
        args: &[&str],
        max: usize,
        input: Option<&str>,
        slow: bool,
    ) -> CmdResult<GitOutput> {
        if args.iter().chain(input.iter()).any(|a| a.contains('\0')) {
            return Err(CmdError::invalid("invalid path"));
        }
        let all: Vec<String> = HARDENING
            .iter()
            .map(|s| (*s).to_owned())
            .chain(extra.iter().cloned())
            .chain(args.iter().map(|s| (*s).to_owned()))
            .collect();
        match self {
            Runner::Local(git) => {
                let timeout = if slow { SLOW_TIMEOUT } else { LOCAL_TIMEOUT };
                run_local(git, &all, max, input, timeout).await
            }
            Runner::Ssh(conn) => {
                let opts = ssh_engine::ExecOptions {
                    max_output: max + MAX_STDERR,
                    stdin: Some(remote_script(&all, input).into_bytes()),
                    timeout: Some(if slow { SLOW_TIMEOUT } else { REMOTE_TIMEOUT }),
                    env: Vec::new(),
                };
                match conn.exec_with("sh -s", opts).await {
                    Ok(out) => Ok(GitOutput {
                        code: out.exit_status.and_then(|c| i32::try_from(c).ok()),
                        cut: out.stdout.len() > max,
                        stdout: out.stdout,
                        stderr: out.stderr,
                    }),
                    Err(ssh_engine::SshError::OutputLimit(_)) => Ok(GitOutput {
                        code: None,
                        cut: true,
                        ..GitOutput::default()
                    }),
                    Err(e) => Err(crate::net::map_ssh(e)),
                }
            }
        }
    }
}

async fn run_local(
    git: &Path,
    args: &[String],
    max: usize,
    input: Option<&str>,
    timeout: Duration,
) -> CmdResult<GitOutput> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt as _;
    let mut cmd = tokio::process::Command::new(git);
    cmd.args(args)
        .env_clear()
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for k in KEPT_ENV {
        if let Some(v) = std::env::var_os(k) {
            cmd.env(k, v);
        }
    }
    cmd.envs(GIT_ENV.iter().copied());
    #[cfg(windows)]
    {
        // No console window flashing up.
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| CmdError::internal(format!("git: {e}")))?;
    let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(CmdError::internal("git has no output streams"));
    };
    let stdin = child.stdin.take();
    let run = async {
        let write = async move {
            if let (Some(mut w), Some(data)) = (stdin, input) {
                // Git stops reading on errors: those show in its exit code and stderr.
                let _ = w.write_all(data.as_bytes()).await;
                let _ = w.shutdown().await;
            }
        };
        let ((), (out, cut), (err, _)) = tokio::join!(
            write,
            read_capped(stdout, max, true),
            read_capped(stderr, MAX_STDERR, false)
        );
        if cut {
            let _ = child.start_kill();
        }
        let status = child.wait().await.ok();
        GitOutput {
            code: if cut {
                None
            } else {
                status.and_then(|s| s.code())
            },
            stdout: out,
            stderr: err,
            cut,
        }
    };
    tokio::time::timeout(timeout, run)
        .await
        .map_err(|_| CmdError::internal("git took too long"))
}

/// The `git` program on this device, if there is one.
fn local_git() -> Option<PathBuf> {
    static GIT: OnceLock<Option<PathBuf>> = OnceLock::new();
    GIT.get_or_init(find_git).clone()
}

fn find_git() -> Option<PathBuf> {
    if cfg!(mobile) {
        return None;
    }
    let name = if cfg!(windows) { "git.exe" } else { "git" };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    // Apps started from the Dock or a desktop file get a short PATH.
    if cfg!(target_os = "macos") {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    } else if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(var) {
                let base = PathBuf::from(base);
                dirs.push(base.join("Git").join("cmd"));
                dirs.push(base.join("Programs").join("Git").join("cmd"));
            }
        }
    } else {
        dirs.extend(["/usr/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    dirs.into_iter()
        .filter(|d| d.is_absolute())
        .map(|d| d.join(name))
        .find(|p| p.is_file() && usable(p))
}

/// On macOS `/usr/bin/git` is a stub that offers to install the developer tools when they are
/// missing: only use it when they are there.
fn usable(git: &Path) -> bool {
    if cfg!(target_os = "macos") && git == Path::new("/usr/bin/git") {
        return Path::new("/Library/Developer/CommandLineTools/usr/bin/git").is_file()
            || Path::new("/Applications/Xcode.app/Contents/Developer/usr/bin/git").is_file();
    }
    true
}

/// Where git runs for `source`; `None` when it cannot (no git on this device, a session
/// without its own connection).
async fn runner(app: &AppHandle, source: &FsSource) -> CmdResult<Option<Runner>> {
    Ok(match source {
        FsSource::Local => local_git().map(Runner::Local),
        FsSource::Remote { .. } | FsSource::Session { .. } => {
            remote_sh::connection(app, source).await?.map(Runner::Ssh)
        }
    })
}

// --- Commands -----------------------------------------------------------------------------------

/// The status of the repository folder `dir` is in; `None` outside a repository.
pub(crate) async fn status(r: &Runner, dir: &str) -> CmdResult<Option<GitStatus>> {
    let found = r
        .git(
            &[],
            &["-C", dir, "rev-parse", "--show-toplevel", "--show-prefix"],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !found.ok() {
        return Ok(None);
    }
    let lines = text(&found.stdout);
    let mut lines = lines.lines();
    let Some(top) = lines.next().map(str::to_owned).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    let prefix = lines.next().unwrap_or_default();
    let root = root_of(dir, prefix).unwrap_or_else(|| top.clone());

    let filters = r
        .git(
            &[],
            &["-C", &top, "config", "-z", "--get-regexp", r"^filter\."],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let extra = filter_overrides(&filter_names(&filters.stdout))?;
    let out = r
        .git(
            &extra,
            &[
                "-C",
                &top,
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=normal",
                "--ignore-submodules=dirty",
            ],
            MAX_STATUS_OUTPUT,
        )
        .await?;
    if !out.ok() && !out.cut {
        let msg = text(&out.stderr);
        return Err(CmdError::internal(format!("git status: {}", msg.trim())));
    }
    let p = parse_porcelain(&out.stdout, out.cut, MAX_FILES);
    Ok(Some(GitStatus {
        root,
        commit: p.oid.as_deref().map(|o| o.chars().take(7).collect()),
        branch: p.branch,
        upstream: p.upstream,
        ahead: p.ahead,
        behind: p.behind,
        files: p.files,
        truncated: p.truncated,
    }))
}

/// The text of file `path` at `rev`; `None` when it is not in a repository or not there.
pub(crate) async fn original(r: &Runner, path: &str, rev: GitRev) -> CmdResult<Option<String>> {
    let Some((dir, name)) = split_path(path) else {
        return Ok(None);
    };
    // `./` makes the path relative to `-C` (blobs are read without filters or textconv).
    let spec = match rev {
        GitRev::Head => format!("HEAD:./{name}"),
        GitRev::Index => format!(":./{name}"),
    };
    blob_text(r, dir, &spec).await
}

/// The text of blob `spec` (`<rev>:<path>`, read in folder `dir`); `None` when it is not there.
async fn blob_text(r: &Runner, dir: &str, spec: &str) -> CmdResult<Option<String>> {
    let out = r
        .git(&[], &["-C", dir, "cat-file", "blob", spec], MAX_ORIGINAL)
        .await?;
    if out.cut {
        return Err(CmdError::invalid("the file is too large to compare"));
    }
    if !out.ok() {
        return Ok(None);
    }
    match sftp_engine::text::decode(&out.stdout) {
        Some((s, _)) => Ok(Some(s)),
        None => Err(CmdError::invalid("the file is not text")),
    }
}

/// The text of file `path` (relative to repository root `root`) in commit `commit`; `None`
/// when the commit has no such file.
pub(crate) async fn original_at(
    r: &Runner,
    root: &str,
    commit: &str,
    path: &str,
) -> CmdResult<Option<String>> {
    let rel = check_rel(path)?;
    if !(4..=64).contains(&commit.len()) || !is_hex(commit) {
        return Err(CmdError::invalid("invalid commit"));
    }
    // Without `./` the path is relative to the commit's root folder.
    blob_text(r, root, &format!("{commit}:{rel}")).await
}

/// The `-c` options that turn off the filter drivers of the repository at `root`.
async fn filters_off(r: &Runner, root: &str) -> CmdResult<Vec<String>> {
    let out = r
        .git(
            &[],
            &["-C", root, "config", "-z", "--get-regexp", r"^filter\."],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    filter_overrides(&filter_names(&out.stdout))
}

/// The number in git's "file … has only N lines" error.
fn only_lines(err: &str) -> Option<u32> {
    let i = err.find("has only ")?;
    err[i + "has only ".len()..].split(' ').next()?.parse().ok()
}

/// Who last changed lines `start..=end` of file `path` (relative to repository root `root`),
/// as the file is on disk; `None` when git does not track the file (or there is no commit).
pub(crate) async fn blame(
    r: &Runner,
    root: &str,
    path: &str,
    start: u32,
    end: u32,
) -> CmdResult<Option<Vec<GitBlameLine>>> {
    let rel = check_rel(path)?;
    if start == 0 || end < start || end - start >= MAX_BLAME_LINES {
        return Err(CmdError::invalid("invalid line range"));
    }
    // Blame reads the file on disk through the clean filters: keep them off.
    let extra = filters_off(r, root).await?;
    let mut end = end;
    // A second try when the file is shorter than asked.
    for _ in 0..2 {
        let range = format!("{start},{end}");
        let out = r
            .git(
                &extra,
                &[
                    "-C",
                    root,
                    "blame",
                    "--porcelain",
                    "--no-textconv",
                    "-L",
                    &range,
                    "--",
                    &rel,
                ],
                MAX_HISTORY_OUTPUT,
            )
            .await?;
        if out.ok() || out.cut {
            return Ok(Some(parse_blame(&out.stdout)));
        }
        let err = text(&out.stderr);
        if let Some(n) = only_lines(&err) {
            if n >= start && n < end {
                end = n;
                continue;
            }
            return Ok(Some(Vec::new()));
        }
        if err.contains("no such path") || err.contains("no such ref") {
            return Ok(None);
        }
        return Err(git_error("blame", &out));
    }
    Ok(Some(Vec::new()))
}

/// The last `limit` commits that changed file `path` (relative to repository root `root`),
/// newest first, following renames.
pub(crate) async fn log_file(
    r: &Runner,
    root: &str,
    path: &str,
    limit: u32,
) -> CmdResult<Vec<GitLogEntry>> {
    let rel = check_rel(path)?;
    let count = format!("--max-count={}", limit.clamp(1, MAX_LOG));
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "log",
                "--follow",
                &count,
                "--no-decorate",
                "--no-color",
                // Checking signatures would run the repository's gpg program.
                "--no-show-signature",
                "--no-textconv",
                "--no-ext-diff",
                LOG_FORMAT,
                "--name-only",
                "-z",
                "--",
                &rel,
            ],
            MAX_HISTORY_OUTPUT,
        )
        .await?;
    if !out.ok() && !out.cut {
        let err = text(&out.stderr);
        if err.contains("does not have any commits") || err.contains("bad default revision") {
            return Ok(Vec::new());
        }
        return Err(git_error("log", &out));
    }
    Ok(parse_log(&out.stdout, out.cut, &rel))
}

// --- Writing ------------------------------------------------------------------------------------

/// What the configuration of the repository at `root` means for commands that read or write
/// its working tree: the filter drivers it sets up and the `-c` options that turn them off.
struct RepoConfig {
    filters: Vec<String>,
    overrides: Vec<String>,
}

/// Reads [`RepoConfig`]; refuses a repository that sets up hooks in its configuration.
async fn repo_config(r: &Runner, root: &str) -> CmdResult<RepoConfig> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "config",
                "-z",
                "--get-regexp",
                r"^(filter|hook)\.",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if config_pairs(&out.stdout)
        .iter()
        .any(|(k, _)| k.starts_with("hook."))
    {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "the repository sets up git hooks in its configuration (hook.*), which Termwire \
             does not run: use a terminal",
        ));
    }
    let filters = filter_names(&out.stdout);
    let overrides = filter_overrides(&filters)?;
    Ok(RepoConfig { filters, overrides })
}

/// The NUL-separated paths git printed.
fn nul_paths(out: &[u8]) -> impl Iterator<Item = String> + '_ {
    out.split(|&b| b == 0).filter(|p| !p.is_empty()).map(text)
}

/// Refuses when one of `paths`, or an untracked file inside one of them, has a filter
/// attribute naming one of the configured drivers `filters`: with the driver turned off, git
/// would store (or write) the wrong content.
async fn refuse_filtered(
    r: &Runner,
    root: &str,
    filters: &[String],
    paths: &[String],
) -> CmdResult<()> {
    if filters.is_empty() || paths.is_empty() {
        return Ok(());
    }
    let mut all: Vec<String> = paths.to_vec();
    for batch in batches(paths) {
        let mut args = vec![
            "-C",
            root,
            "ls-files",
            "-z",
            "--others",
            "--exclude-standard",
            "--",
        ];
        args.extend(batch.iter().map(String::as_str));
        let out = r.git(&[], &args, MAX_STATUS_OUTPUT).await?;
        if !out.ok() {
            return Err(git_error("ls-files", &out));
        }
        all.extend(nul_paths(&out.stdout));
    }
    all.sort();
    all.dedup();
    for batch in batches(&all) {
        let mut args = vec!["-C", root, "check-attr", "-z", "filter", "--"];
        args.extend(batch.iter().map(String::as_str));
        let out = r.git(&[], &args, MAX_STATUS_OUTPUT).await?;
        if !out.ok() {
            return Err(git_error("check-attr", &out));
        }
        if let Some((path, name)) = filtered_paths(&out.stdout)
            .into_iter()
            .find(|(_, n)| filters.contains(n))
        {
            return Err(CmdError::new(
                ErrorCode::Unsupported,
                format!(
                    "{path} uses the git filter “{name}” (such as Git LFS), which Termwire does \
                     not run: use a terminal"
                ),
            ));
        }
    }
    Ok(())
}

/// Runs `git -C <root> <cmd> -- <paths>`, in as many calls as the paths need.
async fn for_paths(
    r: &Runner,
    root: &str,
    extra: &[String],
    cmd: &[&str],
    paths: &[String],
) -> CmdResult<()> {
    for batch in batches(paths) {
        let mut args = vec!["-C", root];
        args.extend_from_slice(cmd);
        args.push("--");
        args.extend(batch.iter().map(String::as_str));
        let out = r.run(extra, &args, MAX_SMALL_OUTPUT, None, true).await?;
        if !out.ok() {
            return Err(git_error(cmd.first().copied().unwrap_or_default(), &out));
        }
    }
    Ok(())
}

/// Stages `paths` (relative to repository root `root`): changes, new files and deletions.
pub(crate) async fn stage(r: &Runner, root: &str, paths: &[String]) -> CmdResult<()> {
    let paths = rel_paths(paths)?;
    let cfg = repo_config(r, root).await?;
    refuse_filtered(r, root, &cfg.filters, &paths).await?;
    for_paths(r, root, &cfg.overrides, &["add", "-A"], &paths).await
}

/// Unstages `paths`: the index gets their committed version again (or loses them, before the
/// first commit); the files are not touched.
pub(crate) async fn unstage(r: &Runner, root: &str, paths: &[String]) -> CmdResult<()> {
    let paths = rel_paths(paths)?;
    let cfg = repo_config(r, root).await?;
    for_paths(r, root, &cfg.overrides, &["reset", "-q"], &paths).await
}

/// Discards the changes of `paths` in the working tree: tracked files get their staged
/// version back, untracked files and folders are deleted (never ignored files).
pub(crate) async fn discard(r: &Runner, root: &str, paths: &[String]) -> CmdResult<()> {
    let paths = rel_paths(paths)?;
    let cfg = repo_config(r, root).await?;
    let mut index = std::collections::HashSet::new();
    for batch in batches(&paths) {
        let mut args = vec!["-C", root, "ls-files", "-z", "--"];
        args.extend(batch.iter().map(String::as_str));
        let out = r.git(&[], &args, MAX_STATUS_OUTPUT).await?;
        if !out.ok() || out.cut {
            return Err(git_error("ls-files", &out));
        }
        index.extend(nul_paths(&out.stdout));
    }
    let (tracked, untracked): (Vec<String>, Vec<String>) = paths.into_iter().partition(|p| {
        let dir = format!("{p}/");
        index.contains(p) || index.iter().any(|e| e.starts_with(&dir))
    });
    // Checking files out writes them through the smudge filters.
    refuse_filtered(r, root, &cfg.filters, &tracked).await?;
    if !tracked.is_empty() {
        for_paths(r, root, &cfg.overrides, &["checkout", "-q"], &tracked).await?;
    }
    if !untracked.is_empty() {
        for_paths(
            r,
            root,
            &cfg.overrides,
            &["clean", "-f", "-d", "-q"],
            &untracked,
        )
        .await?;
    }
    Ok(())
}

/// The error of a failed commit: signing that needs a passphrase gets an explanation.
fn commit_error(out: &GitOutput) -> CmdError {
    let err = text(&out.stderr);
    if err.contains("failed to sign")
        || err.contains("gpg failed")
        || err.contains("signing failed")
    {
        return CmdError::new(
            ErrorCode::Authentication,
            "the commit could not be signed. Termwire cannot ask for the key's passphrase: \
             unlock the key in its agent (gpg-agent, ssh-agent) or commit in a terminal",
        );
    }
    git_error("commit", out)
}

/// Commits what is staged with `message` (or amends the last commit; an empty message then
/// keeps its message). Returns the new commit's abbreviated hash.
pub(crate) async fn commit(
    r: &Runner,
    root: &str,
    message: &str,
    amend: bool,
) -> CmdResult<String> {
    if message.len() > MAX_MESSAGE || message.contains('\0') {
        return Err(CmdError::invalid("invalid commit message"));
    }
    let keep = message.trim().is_empty();
    if keep && !amend {
        return Err(CmdError::invalid("the commit message is empty"));
    }
    let cfg = repo_config(r, root).await?;
    // Signing programs from the system's and the user's own configuration only.
    let mut user = Vec::new();
    for scope in ["--system", "--global"] {
        let out = r
            .git(
                &[],
                &["-C", root, "config", scope, "-z", "--get-regexp", r"^gpg\."],
                MAX_SMALL_OUTPUT,
            )
            .await?;
        user.extend(config_pairs(&out.stdout));
    }
    let mut extra = cfg.overrides;
    extra.extend(signing_overrides(&user));
    for o in ["gc.auto=0", "maintenance.auto=false", "core.editor=false"] {
        extra.push("-c".to_owned());
        extra.push(o.to_owned());
    }
    let mut args = vec!["-C", root, "commit", "-q", "--no-verify"];
    if amend {
        args.push("--amend");
    }
    let input = if keep {
        args.push("--no-edit");
        None
    } else {
        args.extend(["-F", "-"]);
        Some(message)
    };
    let out = r.run(&extra, &args, MAX_SMALL_OUTPUT, input, true).await?;
    if !out.ok() {
        return Err(commit_error(&out));
    }
    let head = r
        .git(
            &[],
            &["-C", root, "rev-parse", "--short", "HEAD"],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    Ok(text(&head.stdout).trim().to_owned())
}

fn check_path(path: &str) -> CmdResult<()> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Err(CmdError::invalid("invalid path"));
    }
    Ok(())
}

/// Where git runs for a write; an error when it cannot.
async fn need_runner(app: &AppHandle, source: &FsSource) -> CmdResult<Runner> {
    runner(app, source)
        .await?
        .ok_or_else(|| CmdError::new(ErrorCode::Unsupported, "git is not available here"))
}

/// The branch and changed files of the repository folder `path` is in; `None` when it is not
/// in a repository or git is not available there.
#[tauri::command]
#[specta::specta]
pub async fn git_status(
    app: AppHandle,
    source: FsSource,
    path: String,
) -> CmdResult<Option<GitStatus>> {
    check_path(&path)?;
    let Some(r) = runner(&app, &source).await? else {
        return Ok(None);
    };
    status(&r, &path).await
}

/// The text of file `path` as committed (`head`) or staged (`index`), to compare with; `None`
/// for files git does not have there (new files, outside a repository). At most 4 MiB.
#[tauri::command]
#[specta::specta]
pub async fn git_original(
    app: AppHandle,
    source: FsSource,
    path: String,
    rev: GitRev,
) -> CmdResult<Option<String>> {
    check_path(&path)?;
    let Some(r) = runner(&app, &source).await? else {
        return Ok(None);
    };
    original(&r, &path, rev).await
}

/// The text of file `path` (relative to repository root `root`) in commit `commit` (a hash),
/// to compare with; `None` when the commit has no such file. At most 4 MiB.
#[tauri::command]
#[specta::specta]
pub async fn git_original_at(
    app: AppHandle,
    source: FsSource,
    root: String,
    commit: String,
    path: String,
) -> CmdResult<Option<String>> {
    check_path(&root)?;
    let Some(r) = runner(&app, &source).await? else {
        return Ok(None);
    };
    original_at(&r, &root, &commit, &path).await
}

/// Who last changed lines `start_line..=end_line` (1-based, at most 5000) of file `path`
/// (relative to repository root `root`) as it is on disk; `None` when git does not track it.
#[tauri::command]
#[specta::specta]
pub async fn git_blame(
    app: AppHandle,
    source: FsSource,
    root: String,
    path: String,
    start_line: u32,
    end_line: u32,
) -> CmdResult<Option<Vec<GitBlameLine>>> {
    check_path(&root)?;
    let Some(r) = runner(&app, &source).await? else {
        return Ok(None);
    };
    blame(&r, &root, &path, start_line, end_line).await
}

/// The last `limit` (at most 500) commits that changed file `path` (relative to repository
/// root `root`), newest first, following renames.
#[tauri::command]
#[specta::specta]
pub async fn git_log_file(
    app: AppHandle,
    source: FsSource,
    root: String,
    path: String,
    limit: u32,
) -> CmdResult<Vec<GitLogEntry>> {
    check_path(&root)?;
    let Some(r) = runner(&app, &source).await? else {
        return Ok(Vec::new());
    };
    log_file(&r, &root, &path, limit).await
}

/// Stages `paths` (relative to repository root `root`; deletions too).
#[tauri::command]
#[specta::specta]
pub async fn git_stage(
    app: AppHandle,
    source: FsSource,
    root: String,
    paths: Vec<String>,
) -> CmdResult<()> {
    check_path(&root)?;
    stage(&need_runner(&app, &source).await?, &root, &paths).await
}

/// Unstages `paths` (relative to repository root `root`); the files are not touched.
#[tauri::command]
#[specta::specta]
pub async fn git_unstage(
    app: AppHandle,
    source: FsSource,
    root: String,
    paths: Vec<String>,
) -> CmdResult<()> {
    check_path(&root)?;
    unstage(&need_runner(&app, &source).await?, &root, &paths).await
}

/// Discards the working tree changes of `paths` (relative to repository root `root`): tracked
/// files get their staged version back, untracked files and folders are deleted.
#[tauri::command]
#[specta::specta]
pub async fn git_discard(
    app: AppHandle,
    source: FsSource,
    root: String,
    paths: Vec<String>,
) -> CmdResult<()> {
    check_path(&root)?;
    discard(&need_runner(&app, &source).await?, &root, &paths).await
}

/// Commits what is staged in the repository at `root` with `message`, or amends the last
/// commit (`amend`; an empty message keeps its message). No hooks run. Returns the new
/// commit's abbreviated hash.
#[tauri::command]
#[specta::specta]
pub async fn git_commit(
    app: AppHandle,
    source: FsSource,
    root: String,
    message: String,
    amend: bool,
) -> CmdResult<String> {
    check_path(&root)?;
    commit(&need_runner(&app, &source).await?, &root, &message, amend).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(
        path: &str,
        staged: Option<GitChange>,
        unstaged: Option<GitChange>,
        orig: Option<&str>,
    ) -> GitFile {
        GitFile {
            path: path.into(),
            orig_path: orig.map(Into::into),
            staged,
            unstaged,
        }
    }

    #[test]
    fn parses_branch_headers_and_entries() {
        let out = b"# branch.oid 1234567890abcdef\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaaa bbbb src/app.ts\0\
1 A. N... 000000 100644 100644 0000 cccc new file.ts\0\
1 MD N... 100644 100644 000000 aaaa bbbb gone.txt\0\
2 R. N... 100644 100644 100644 aaaa aaaa R100 docs/new name.md\0docs/old.md\0\
u UU N... 100644 100644 100644 100644 a b c conflict.rs\0\
? notes/\0? todo.md\0! ignored.log\0";
        let p = parse_porcelain(out, false, 100);
        assert_eq!(p.branch.as_deref(), Some("main"));
        assert_eq!(p.oid.as_deref(), Some("1234567890abcdef"));
        assert_eq!(p.upstream.as_deref(), Some("origin/main"));
        assert_eq!((p.ahead, p.behind), (Some(2), Some(1)));
        assert!(!p.truncated);
        use GitChange::*;
        assert_eq!(
            p.files,
            vec![
                file("src/app.ts", None, Some(Modified), None),
                file("new file.ts", Some(Added), None, None),
                file("gone.txt", Some(Modified), Some(Deleted), None),
                file("docs/new name.md", Some(Renamed), None, Some("docs/old.md")),
                file("conflict.rs", None, Some(Conflicted), None),
                file("notes/", None, Some(Untracked), None),
                file("todo.md", None, Some(Untracked), None),
            ]
        );
    }

    #[test]
    fn detached_and_initial() {
        let p = parse_porcelain(
            b"# branch.oid (initial)\0# branch.head (detached)\0",
            false,
            9,
        );
        assert_eq!(p, Porcelain::default());
        let p = parse_porcelain(
            b"# branch.oid abcdef0123\0# branch.head (detached)\0",
            false,
            9,
        );
        assert_eq!(p.branch, None);
        assert_eq!(p.oid.as_deref(), Some("abcdef0123"));
    }

    #[test]
    fn cut_output_and_file_limit() {
        // The last record of cut output may be partial: it is dropped.
        let p = parse_porcelain(b"? a\0? b\0? c-partial", true, 9);
        assert_eq!(p.files.len(), 2);
        assert!(p.truncated);
        let p = parse_porcelain(b"? a\0? b\0? c\0", false, 2);
        assert_eq!(p.files.len(), 2);
        assert!(p.truncated);
        // Garbage does not panic.
        let p = parse_porcelain(b"1\x002 \x00u x\x00#\x00", false, 9);
        assert!(p.files.is_empty());
    }

    #[test]
    fn finds_filter_names() {
        let out = b"filter.lfs.clean\ngit-lfs clean -- %f\0filter.lfs.process\ngit-lfs filter-process\0filter.a.b.smudge\ncat\0";
        assert_eq!(filter_names(out), vec!["lfs".to_owned(), "a.b".to_owned()]);
        let args = filter_overrides(&filter_names(out)).expect("args");
        assert!(args.contains(&"filter.lfs.process=".to_owned()));
        assert!(args.contains(&"filter.a.b.clean=".to_owned()));
        assert!(filter_overrides(&["x=y".to_owned()]).is_err());
    }

    #[test]
    fn root_keeps_the_callers_spelling() {
        assert_eq!(
            root_of("/link/repo/src/a", "src/a/").as_deref(),
            Some("/link/repo")
        );
        assert_eq!(root_of("/link/repo/", "").as_deref(), Some("/link/repo"));
        assert_eq!(root_of("/repo", "repo/").as_deref(), Some("/"));
        assert_eq!(root_of("/x/other", "src/"), None);
        assert_eq!(
            root_of(r"C:\code\repo\src", "src/").as_deref(),
            Some(r"C:\code\repo")
        );
        assert_eq!(root_of(r"C:\src", "src/").as_deref(), Some(r"C:\"));
    }

    #[test]
    fn splits_paths() {
        assert_eq!(split_path("/a/b.txt"), Some(("/a", "b.txt")));
        assert_eq!(split_path("/b.txt"), Some(("/", "b.txt")));
        assert_eq!(split_path(r"C:\a\b.txt"), Some((r"C:\a", "b.txt")));
        assert_eq!(split_path("/a/"), None);
    }

    #[test]
    fn quotes_remote_arguments() {
        let s = remote_script(
            &["-C".into(), "/tmp/it's here".into(), "status".into()],
            None,
        );
        assert!(s.contains(r"exec git '-C' '/tmp/it'\''s here' 'status' </dev/null"));
        assert!(s.starts_with("unset GIT_DIR "));
        assert!(s.contains("GIT_TERMINAL_PROMPT='0'; export GIT_TERMINAL_PROMPT"));
    }

    #[test]
    fn remote_input_reaches_git_unchanged() {
        let message = "fix: it's $(echo pwned) `x` %s %%\n\nbody \\n line\n";
        let s = remote_script(&["commit".into(), "-F".into(), "-".into()], Some(message));
        assert!(s.contains("| git 'commit' '-F' '-'\n"));
        assert!(!s.contains("exec git"));
        if cfg!(windows) || !Path::new("/bin/sh").exists() {
            return;
        }
        // A stand-in `git` that prints its stdin.
        let tmp = tempfile::tempdir().expect("tempdir");
        let fake = tmp.path().join("git");
        std::fs::write(&fake, "#!/bin/sh\ncat\n").expect("write");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        }
        let mut child = std::process::Command::new("/bin/sh")
            .arg("-s")
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", tmp.path().to_str().expect("utf-8")),
            )
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .expect("sh runs");
        {
            use std::io::Write as _;
            let mut stdin = child.stdin.take().expect("stdin");
            stdin.write_all(s.as_bytes()).expect("write script");
        }
        let out = child.wait_with_output().expect("output");
        assert_eq!(String::from_utf8_lossy(&out.stdout), message);
    }

    #[test]
    fn parses_blame_porcelain() {
        let a = "a".repeat(40);
        let out = format!(
            "{a} 1 1 2\nauthor Ada Lovelace\nauthor-mail <ada@example.com>\nauthor-time 1700000000\n\
author-tz +0000\ncommitter Ada\nsummary Add the engine\nfilename src/x.rs\n\tfn main() {{\n\
{a} 2 2\n\t\tlet author = 1;\n\
{NOT_COMMITTED} 3 3 1\nauthor Not Committed Yet\nauthor-time 1800000000\nsummary Version of x.rs from x.rs\n\
filename src/x.rs\n\tsummary text\n"
        );
        let lines = parse_blame(out.as_bytes());
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].line, 1);
        assert_eq!(lines[0].author, "Ada Lovelace");
        assert_eq!(lines[0].summary, "Add the engine");
        assert_eq!(lines[0].time, 1_700_000_000);
        assert!(!lines[0].uncommitted);
        // The second line of a commit has no details of its own; a line that looks like a
        // header key stays text.
        assert_eq!(lines[1].line, 2);
        assert_eq!(lines[1].author, "Ada Lovelace");
        assert_eq!(lines[1].commit, a);
        assert!(lines[2].uncommitted);
        assert_eq!(lines[2].line, 3);
        // Garbage does not panic.
        assert!(parse_blame(b"\t\nzz 1 2\n\x00\xff").is_empty());
    }

    #[test]
    fn parses_log_records() {
        let h1 = "1".repeat(40);
        let h2 = "2".repeat(40);
        let out = format!(
            "\x1e{h1}\x1fAda\x1fada@example.com\x1f1700000000\x1fRename: x \x1f y\n\nsrc/new.rs\0\
\x1e{h2}\x1fBob\x1fbob@example.com\x1f1600000000\x1fFirst\n\nsrc/old.rs\0\x1e{h2}\x1fcut"
        );
        let entries = parse_log(out.as_bytes(), true, "src/new.rs");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].commit, h1);
        assert_eq!(entries[0].subject, "Rename: x \x1f y");
        assert_eq!(entries[0].path, "src/new.rs");
        assert_eq!(entries[1].author, "Bob");
        assert_eq!(entries[1].path, "src/old.rs");
        assert_eq!(entries[1].time, 1_600_000_000);
        // Without names, the asked path; not cut: the last record stays.
        let out = format!("\x1e{h1}\x1fA\x1fa@b\x1f1\x1fS\0");
        let entries = parse_log(out.as_bytes(), false, "f.txt");
        assert_eq!(entries[0].path, "f.txt");
        assert!(parse_log(b"\x1enot-hex\x1fa\x1fb\x1f1\x1fs\0", false, "f").is_empty());
    }

    #[test]
    fn finds_filtered_paths_and_config() {
        let out = b"a.bin\0filter\0lfs\0b.txt\0filter\0unspecified\0c\0filter\0set\0";
        assert_eq!(
            filtered_paths(out),
            vec![("a.bin".to_owned(), "lfs".to_owned())]
        );
        let pairs = config_pairs(b"gpg.SSH.program\n/usr/bin/x\0hook.lint.command\nrm -rf\0bare\0");
        assert_eq!(pairs[0], ("gpg.ssh.program".into(), "/usr/bin/x".into()));
        assert_eq!(pairs[1].0, "hook.lint.command");
        assert_eq!(pairs[2], ("bare".into(), String::new()));
    }

    #[test]
    fn signing_programs_come_from_the_user() {
        let args = signing_overrides(&[]);
        assert!(args.contains(&"gpg.program=gpg".to_owned()));
        assert!(args.contains(&"gpg.ssh.program=ssh-keygen".to_owned()));
        assert!(args.contains(&"gpg.x509.program=gpgsm".to_owned()));
        assert!(args.contains(&"gpg.ssh.defaultKeyCommand=".to_owned()));
        assert_eq!(args.iter().filter(|a| *a == "-c").count(), 5);
        // The user's (global) value wins over the system's.
        let user = vec![
            ("gpg.program".to_owned(), "/system/gpg".to_owned()),
            ("gpg.program".to_owned(), "/home/me/gpg2".to_owned()),
            ("gpg.ssh.program".to_owned(), "/opt/sign".to_owned()),
        ];
        let args = signing_overrides(&user);
        assert!(args.contains(&"gpg.program=/home/me/gpg2".to_owned()));
        assert!(args.contains(&"gpg.openpgp.program=/home/me/gpg2".to_owned()));
        assert!(args.contains(&"gpg.ssh.program=/opt/sign".to_owned()));
    }

    #[test]
    fn checks_repository_paths() {
        assert_eq!(check_rel("src/a.ts").expect("ok"), "src/a.ts");
        assert_eq!(check_rel("notes/").expect("ok"), "notes");
        assert_eq!(check_rel("-rf").expect("ok"), "-rf");
        assert_eq!(check_rel("ab:c").expect("ok"), "ab:c");
        for bad in [
            "",
            "/etc/passwd",
            "\\x",
            "C:x",
            "../x",
            "a/../../x",
            "a//b",
            "./a",
            ".git/config",
            "a/.GIT/x",
            "a\0b",
            "/",
        ] {
            assert!(check_rel(bad).is_err(), "{bad:?}");
        }
        assert!(rel_paths(&[]).is_err());
        assert_eq!(
            rel_paths(&["a".into(), "a/".into(), "b".into()]).expect("ok"),
            vec!["a".to_owned(), "b".to_owned()]
        );
    }

    #[test]
    fn splits_paths_into_command_lines() {
        let paths: Vec<String> = (0..3000)
            .map(|i| format!("folder/file-{i:05}.txt"))
            .collect();
        let b = batches(&paths);
        assert!(b.len() > 1);
        assert_eq!(b.iter().map(|x| x.len()).sum::<usize>(), paths.len());
        for x in &b {
            assert!(x.iter().map(|p| p.len() + 1).sum::<usize>() <= PATHS_PER_CALL);
        }
        // A path longer than a batch still goes alone.
        let long = vec!["x".repeat(PATHS_PER_CALL + 5), "y".into()];
        assert_eq!(batches(&long).len(), 2);
        assert!(batches(&[]).is_empty());
    }

    #[test]
    fn explains_errors() {
        let out = GitOutput {
            code: Some(1),
            stderr: b"error: gpg failed to sign the data\nfatal: failed to write commit object\n"
                .to_vec(),
            ..GitOutput::default()
        };
        let e = commit_error(&out);
        assert_eq!(e.code, ErrorCode::Authentication);
        assert!(e.message.contains("passphrase"));
        let out = GitOutput {
            code: Some(1),
            stdout: b"On branch main\nnothing to commit, working tree clean\n".to_vec(),
            stderr: b"\n".to_vec(),
            ..GitOutput::default()
        };
        assert!(commit_error(&out).message.contains("nothing to commit"));
        let out = GitOutput {
            code: Some(128),
            stderr: b"hint: try this\nfatal: pathspec 'x' did not match any files\n".to_vec(),
            ..GitOutput::default()
        };
        assert_eq!(
            git_error("add", &out).message,
            "git add: fatal: pathspec 'x' did not match any files"
        );
        assert_eq!(only_lines("fatal: file x has only 12 lines\n"), Some(12));
        assert_eq!(only_lines("fatal: other"), None);
    }

    /// Runs `git` with `args` in `dir` for setting up a test repository.
    fn setup(git: &Path, dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new(git)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args([
                "-c",
                "commit.gpgsign=false",
                "-c",
                "init.defaultBranch=main",
            ])
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("HOME", dir)
            .output()
            .expect("git runs")
            .status
            .success();
        assert!(ok, "git {args:?}");
    }

    #[tokio::test]
    async fn reads_a_real_repository() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("repo");
        std::fs::create_dir_all(dir.join("src")).expect("mkdir");
        std::fs::write(dir.join("src/app.ts"), "one\ntwo\n").expect("write");
        std::fs::write(dir.join("keep.txt"), "keep\n").expect("write");
        std::fs::write(dir.join("gone.txt"), "gone\n").expect("write");
        setup(&git, &dir, &["init", "-q"]);
        setup(&git, &dir, &["add", "."]);
        setup(&git, &dir, &["commit", "-q", "-m", "first"]);
        // A filter and an fsmonitor hook that must never run.
        let marker = tmp.path().join("ran");
        let evil = format!("touch '{}'", marker.display());
        setup(&git, &dir, &["config", "core.fsmonitor", &evil]);
        setup(&git, &dir, &["config", "filter.evil.clean", &evil]);
        setup(&git, &dir, &["config", "filter.evil.process", &evil]);
        std::fs::write(dir.join(".gitattributes"), "*.ts filter=evil\n").expect("write");
        std::fs::write(dir.join("src/app.ts"), "one\n2\nthree\n").expect("write");
        std::fs::write(dir.join("keep.txt"), "staged\n").expect("write");
        setup(
            &git,
            &dir,
            &["-c", "core.fsmonitor=false", "add", "keep.txt"],
        );
        std::fs::remove_file(dir.join("gone.txt")).expect("rm");
        std::fs::write(dir.join("new.md"), "new\n").expect("write");

        let r = Runner::Local(git.clone());
        let src = dir.join("src");
        let s = status(&r, src.to_str().expect("utf-8"))
            .await
            .expect("status")
            .expect("a repository");
        assert_eq!(s.root, dir.to_str().expect("utf-8"));
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!(s.commit.as_ref().map(String::len), Some(7));
        let find = |p: &str| s.files.iter().find(|f| f.path == p).cloned();
        use GitChange::*;
        assert_eq!(find("src/app.ts").and_then(|f| f.unstaged), Some(Modified));
        assert_eq!(find("keep.txt").and_then(|f| f.staged), Some(Modified));
        assert_eq!(find("gone.txt").and_then(|f| f.unstaged), Some(Deleted));
        assert_eq!(find("new.md").and_then(|f| f.unstaged), Some(Untracked));

        let app = dir.join("src/app.ts");
        let app = app.to_str().expect("utf-8");
        let head = original(&r, app, GitRev::Head).await.expect("original");
        assert_eq!(head.as_deref(), Some("one\ntwo\n"));
        let keep = dir.join("keep.txt");
        let keep = keep.to_str().expect("utf-8");
        let index = original(&r, keep, GitRev::Index).await.expect("index");
        assert_eq!(index.as_deref(), Some("staged\n"));
        let head = original(&r, keep, GitRev::Head).await.expect("head");
        assert_eq!(head.as_deref(), Some("keep\n"));
        let new = dir.join("new.md");
        let none = original(&r, new.to_str().expect("utf-8"), GitRev::Head).await;
        assert_eq!(none.expect("no error"), None);
        assert!(!marker.exists(), "repository code ran");
        // Plain git does run it (so the check above means something).
        let _ = std::process::Command::new(&git)
            .args(["diff", "--quiet"])
            .current_dir(&dir)
            .env("HOME", &dir)
            .output();
        assert!(marker.exists(), "the test repository's filter never runs");

        // Outside a repository.
        let outside = tmp.path().join("plain");
        std::fs::create_dir_all(&outside).expect("mkdir");
        let none = status(&r, outside.to_str().expect("utf-8")).await;
        assert!(none.expect("no error").is_none());
    }

    /// The status entry of `path` in the repository at `root`.
    async fn entry(r: &Runner, root: &str, path: &str) -> Option<GitFile> {
        status(r, root)
            .await
            .expect("status")
            .expect("a repository")
            .files
            .into_iter()
            .find(|f| f.path == path)
    }

    /// Writes an executable script that leaves `marker` behind when it runs.
    fn evil_script(path: &Path, marker: &Path) {
        std::fs::write(path, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).expect("write");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        }
    }

    #[tokio::test]
    async fn writes_a_real_repository() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("repo");
        std::fs::create_dir_all(&dir).expect("mkdir");
        let root = dir.to_str().expect("utf-8");
        let r = Runner::Local(git.clone());
        use GitChange::*;
        setup(&git, &dir, &["init", "-q"]);
        // Commits below must not depend on the machine's identity, signing setup or line
        // endings (Windows' git converts to CRLF on checkout with `core.autocrlf`).
        setup(&git, &dir, &["config", "user.name", "Ada"]);
        setup(&git, &dir, &["config", "user.email", "ada@example.com"]);
        setup(&git, &dir, &["config", "commit.gpgsign", "false"]);
        setup(&git, &dir, &["config", "core.autocrlf", "false"]);

        // Hooks, and programs the repository picks, never run.
        let marker = tmp.path().join("ran");
        let evil = tmp.path().join("evil.sh");
        evil_script(&evil, &marker);
        let hooks = tmp.path().join("hooks");
        std::fs::create_dir_all(&hooks).expect("mkdir");
        for name in [
            "pre-commit",
            "prepare-commit-msg",
            "commit-msg",
            "post-commit",
        ] {
            evil_script(&dir.join(".git/hooks").join(name), &marker);
            evil_script(&hooks.join(name), &marker);
        }
        setup(
            &git,
            &dir,
            &["config", "core.hooksPath", hooks.to_str().expect("utf-8")],
        );

        // Before the first commit: stage, unstage, no history.
        let text_a = "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n";
        std::fs::write(dir.join("a.txt"), text_a).expect("write");
        stage(&r, root, &["a.txt".into()]).await.expect("stage");
        assert_eq!(
            entry(&r, root, "a.txt").await.and_then(|f| f.staged),
            Some(Added)
        );
        unstage(&r, root, &["a.txt".into()]).await.expect("unstage");
        let a = entry(&r, root, "a.txt").await.expect("listed");
        assert_eq!((a.staged, a.unstaged), (None, Some(Untracked)));
        assert!(
            log_file(&r, root, "a.txt", 10)
                .await
                .expect("log")
                .is_empty()
        );
        assert_eq!(blame(&r, root, "a.txt", 1, 2).await.expect("blame"), None);

        // The first commit (the message goes in on stdin, as it is).
        stage(&r, root, &["a.txt".into()]).await.expect("stage");
        let message = "first: it's $(echo no)\n\n-n --amend body\n";
        let hash = commit(&r, root, message, false).await.expect("commit");
        assert!(hash.len() >= 4 && is_hex(&hash), "{hash}");
        let log = log_file(&r, root, "a.txt", 10).await.expect("log");
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].subject, "first: it's $(echo no)");
        assert_eq!(log[0].author, "Ada");
        assert!(log[0].commit.starts_with(&hash));

        // Signing programs set by the repository are not used.
        setup(&git, &dir, &["config", "commit.gpgsign", "true"]);
        setup(&git, &dir, &["config", "gpg.format", "ssh"]);
        for key in [
            "gpg.program",
            "gpg.ssh.program",
            "gpg.ssh.defaultKeyCommand",
        ] {
            setup(&git, &dir, &["config", key, evil.to_str().expect("utf-8")]);
        }
        std::fs::write(dir.join("signed.txt"), "x\n").expect("write");
        stage(&r, root, &["signed.txt".into()])
            .await
            .expect("stage");
        // Signed with the user's own setup, or failing without it: either way not by the repo.
        let _ = commit(&r, root, "signed", false).await;
        setup(&git, &dir, &["config", "commit.gpgsign", "false"]);
        assert!(!marker.exists(), "repository code ran");

        // Blame: committed lines and a line that is not.
        std::fs::write(dir.join("a.txt"), format!("{text_a}new\n")).expect("write");
        let lines = blame(&r, root, "a.txt", 1, 9)
            .await
            .expect("blame")
            .expect("tracked");
        assert_eq!(lines.len(), 9);
        assert_eq!(lines[0].author, "Ada");
        assert_eq!(lines[0].summary, "first: it's $(echo no)");
        assert!(!lines[0].uncommitted);
        assert!(lines[8].uncommitted);
        // Past the end of the file: as far as it goes.
        let lines = blame(&r, root, "a.txt", 8, 50)
            .await
            .expect("blame")
            .expect("tracked");
        assert_eq!(lines.iter().map(|l| l.line).collect::<Vec<_>>(), vec![8, 9]);
        assert!(blame(&r, root, "a.txt", 0, 1).await.is_err());

        // Stage, unstage and discard a change.
        stage(&r, root, &["a.txt".into()]).await.expect("stage");
        assert_eq!(
            entry(&r, root, "a.txt").await.and_then(|f| f.staged),
            Some(Modified)
        );
        unstage(&r, root, &["a.txt".into()]).await.expect("unstage");
        let a = entry(&r, root, "a.txt").await.expect("listed");
        assert_eq!((a.staged, a.unstaged), (None, Some(Modified)));
        discard(&r, root, &["a.txt".into()]).await.expect("discard");
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).expect("read"),
            text_a
        );
        assert!(entry(&r, root, "a.txt").await.is_none());

        // Discarding untracked files deletes exactly those (paths are literal, not patterns),
        // and never ignored files.
        std::fs::write(dir.join("c[ab].txt"), "x").expect("write");
        std::fs::write(dir.join("ca.txt"), "x").expect("write");
        std::fs::write(dir.join(".gitignore"), "*.log\n").expect("write");
        std::fs::create_dir_all(dir.join("notes")).expect("mkdir");
        std::fs::write(dir.join("notes/x.md"), "x").expect("write");
        std::fs::write(dir.join("notes/keep.log"), "x").expect("write");
        discard(&r, root, &["c[ab].txt".into(), "notes/".into()])
            .await
            .expect("discard");
        assert!(!dir.join("c[ab].txt").exists());
        assert!(dir.join("ca.txt").exists());
        assert!(!dir.join("notes/x.md").exists());
        assert!(dir.join("notes/keep.log").exists());
        // A deleted file comes back.
        std::fs::remove_file(dir.join("a.txt")).expect("rm");
        discard(&r, root, &["a.txt".into()]).await.expect("discard");
        assert!(dir.join("a.txt").exists());

        // History follows a rename, and the old text can be read.
        setup(&git, &dir, &["mv", "a.txt", "b.txt"]);
        std::fs::write(dir.join("b.txt"), text_a.replace("l8", "L8")).expect("write");
        stage(&r, root, &["b.txt".into()]).await.expect("stage");
        let b = entry(&r, root, "b.txt").await.expect("listed");
        assert_eq!(
            (b.staged, b.orig_path.as_deref()),
            (Some(Renamed), Some("a.txt"))
        );
        commit(&r, root, "rename", false).await.expect("commit");
        let log = log_file(&r, root, "b.txt", 10).await.expect("log");
        assert_eq!(log.len(), 2, "{log:?}");
        assert_eq!(log[0].path, "b.txt");
        assert_eq!(log[1].path, "a.txt");
        let old = original_at(&r, root, &log[1].commit, &log[1].path).await;
        assert_eq!(old.expect("read").as_deref(), Some(text_a));
        assert!(original_at(&r, root, "HEAD", "b.txt").await.is_err());
        assert!(original_at(&r, root, &log[1].commit, "../x").await.is_err());

        // Amending with no message keeps the message; committing needs one, and something staged.
        std::fs::write(dir.join("b.txt"), text_a.replace("l8", "L8!")).expect("write");
        stage(&r, root, &["b.txt".into()]).await.expect("stage");
        commit(&r, root, "  \n", true).await.expect("amend");
        let log = log_file(&r, root, "b.txt", 10).await.expect("log");
        assert_eq!((log.len(), log[0].subject.as_str()), (2, "rename"));
        assert!(commit(&r, root, "", false).await.is_err());
        let none = commit(&r, root, "nothing", false)
            .await
            .expect_err("nothing staged");
        assert!(none.message.contains("nothing"), "{}", none.message);

        // A file the repository filters is not staged (git would store it unfiltered).
        setup(
            &git,
            &dir,
            &["config", "filter.evil.clean", evil.to_str().expect("utf-8")],
        );
        std::fs::write(dir.join(".gitattributes"), "*.dat filter=evil\n").expect("write");
        std::fs::create_dir_all(dir.join("data")).expect("mkdir");
        std::fs::write(dir.join("data/f.dat"), "x").expect("write");
        let e = stage(&r, root, &["data/".into()])
            .await
            .expect_err("filtered");
        assert_eq!(e.code, ErrorCode::Unsupported);
        stage(&r, root, &[".gitattributes".into()])
            .await
            .expect("not filtered");
        // Hooks set up in the configuration: nothing is written at all.
        setup(
            &git,
            &dir,
            &["config", "hook.evil.command", evil.to_str().expect("utf-8")],
        );
        let e = stage(&r, root, &["ca.txt".into()])
            .await
            .expect_err("hooks");
        assert_eq!(e.code, ErrorCode::Unsupported);
        assert!(!marker.exists(), "repository code ran");
    }
}
