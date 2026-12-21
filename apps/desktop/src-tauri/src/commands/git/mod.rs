// SPDX-License-Identifier: GPL-3.0-or-later
//! Git for the editor: the branch and changed files of the repository a folder is in
//! ([`git_status`]), a file's committed, staged or older text for comparisons
//! ([`git_original`], [`git_original_at`]), who changed which line ([`git_blame`]) and a file's
//! history ([`git_log_file`]); and the few writes the Changes view offers: staging
//! ([`git_stage`], [`git_unstage`]), discarding ([`git_discard`]), committing ([`git_commit`])
//! and switching branches ([`git_branches`], [`git_switch`], [`git_stash_push`]). Merging,
//! rebasing, the operation in progress and managing branches are in [`branch`], the commit
//! graph and commit details in [`history`], the stash list
//! in [`stash`], tags in [`tags`], talking to remotes in [`remote`], cloning in [`clone`].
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
//! - Hooks do not run (outside trusted folders, below): `core.hooksPath=/dev/null` and
//!   `--no-verify`; a repository that sets up hooks in its configuration (`hook.*`, newer git)
//!   is refused rather than trusted.
//! - Filters stay off (outside trusted folders). Staging or discarding a file whose attributes
//!   name a configured filter driver (Git LFS and the like) is refused: with the driver turned
//!   off git would store or write the wrong content.
//! - Untracked files are deleted only by [`git_discard`] (`git clean` of exactly those paths,
//!   never ignored files), which the UI asks to confirm.
//! - No automatic maintenance (`gc.auto=0`, `maintenance.auto=false`) and no editor
//!   (`core.editor=false`) after a commit.
//! - Branches: names are checked before they go on the command line (never an option, never a
//!   revision expression), new names also with `git check-ref-format --branch`; a switch never
//!   forces (local changes that would be overwritten make it fail, with
//!   [`ErrorCode::Conflict`]), never guesses a branch from a remote one, and does not recurse
//!   into submodules. A switch or stash that would write files using a filter driver is
//!   refused, like staging them.
//! - In a folder the user trusts ([`crate::trust`], on this device only), the repository's own
//!   code may run: hooks (`pre-commit`, `commit-msg`, `post-checkout`…), filters (Git LFS) and
//!   the repository's signing programs, with the login shell's environment (hooks run the
//!   user's tools) and longer time limits. Everything else above still holds.
//! - Commit signing: the user's choice to sign (`commit.gpgSign`, `gpg.format`, the key) still
//!   applies, but the programs git runs for it (`gpg.program`, `gpg.ssh.program`,
//!   `gpg.x509.program`, `gpg.ssh.defaultKeyCommand`) are taken only from the user's own (global)
//!   and the system's configuration, never from the repository's. Git cannot ask for a
//!   passphrase here (no terminal); when signing needs one that no agent provides, the commit
//!   fails with an error that says so, and nothing is committed unsigned.

pub mod branch;
pub mod clone;
pub mod conflict;
pub mod history;
pub mod remote;
pub mod stash;
mod status_cache;
pub mod tags;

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
/// Most branches [`git_branches`] lists (the most recently committed to).
const MAX_BRANCHES: usize = 2_000;
/// Longest stash message.
const MAX_STASH_MESSAGE: usize = 500;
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
const SLOW_TIMEOUT: Duration = Duration::from_mins(1);
/// For writes in trusted folders, where hooks run (a `pre-commit` hook that runs the tests).
const HOOK_TIMEOUT: Duration = Duration::from_mins(10);
/// The hardening options that keep hooks from running ([`HARDENING`]); left out where the
/// folder is trusted.
const NO_HOOKS: &str = "core.hooksPath=/dev/null";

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
    /// What the conflict is about, for a file with one (`unstaged` is `Conflicted`).
    pub conflict: Option<conflict::GitConflict>,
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
    /// A merge, rebase, cherry-pick or revert that is in progress (stopped on conflicts).
    pub operation: Option<branch::GitOperation>,
}

/// The code of its own a repository would run: its hooks and filter drivers, and whether it
/// may (its folder is trusted).
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoCode {
    /// The folder is trusted: hooks and filters run.
    pub trusted: bool,
    /// The folder could be trusted (it is on this device).
    pub can_trust: bool,
    /// Hooks that are set up (`pre-commit`…; `hook.*` configuration as `config`), sorted.
    pub hooks: Vec<String>,
    /// Filter drivers configured (`lfs`…).
    pub filters: Vec<String>,
}

/// The hooks git runs on the client side (what is in the hooks folder under these names).
const CLIENT_HOOKS: &[&str] = &[
    "applypatch-msg",
    "pre-applypatch",
    "post-applypatch",
    "pre-commit",
    "pre-merge-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "pre-rebase",
    "post-checkout",
    "post-merge",
    "pre-push",
    "post-rewrite",
    "post-index-change",
    "reference-transaction",
    "pre-auto-gc",
    "fsmonitor-watchman",
];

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

/// A local or remote-tracking branch ([`git_branches`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    /// The short name: `main`, `feature/x`; `origin/main` for a remote-tracking branch.
    pub name: String,
    /// The full name: `refs/heads/main`, `refs/remotes/origin/main`.
    pub refname: String,
    /// A remote-tracking branch (`refs/remotes/…`).
    pub remote: bool,
    /// The checked-out branch.
    pub current: bool,
    /// The upstream of a local branch (`origin/main`), if it has one.
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    /// The upstream is set but no longer exists.
    pub gone: bool,
    /// When the branch's last commit was made (seconds since 1970).
    pub time: u32,
}

/// The branches of a repository ([`git_branches`]), most recently committed to first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitBranches {
    pub branches: Vec<GitBranch>,
    /// More branches exist than are listed.
    pub truncated: bool,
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
                        conflict: conflict::GitConflict::from_xy(xy),
                    }
                } else {
                    GitFile {
                        path: text(path),
                        orig_path,
                        staged: change(x),
                        unstaged: change(y),
                        conflict: None,
                    }
                }
            }
            b'?' => GitFile {
                path: text(rec.get(2..).unwrap_or_default()),
                orig_path: None,
                staged: None,
                unstaged: Some(GitChange::Untracked),
                conflict: None,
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

/// The `--format` of [`branches`]: NUL-separated fields, a line per branch (ref names cannot
/// hold newlines or NUL).
const BRANCH_FORMAT: &str = "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00\
                             %(upstream:track,nobracket)%00%(committerdate:unix)%00%(symref)";

/// Parses `git for-each-ref` output in [`BRANCH_FORMAT`]. Symbolic refs (`origin/HEAD`) and
/// refs outside `refs/heads` and `refs/remotes` are left out.
pub(crate) fn parse_branches(out: &[u8]) -> Vec<GitBranch> {
    let mut lines: Vec<&[u8]> = out.split(|&b| b == b'\n').collect();
    // Complete output ends with a newline; in cut output the last line is partial.
    lines.pop();
    let mut branches = Vec::new();
    for line in lines {
        let f: Vec<String> = line.split(|&b| b == 0).map(text).collect();
        let [refname, head, upstream, track, time, symref] = f.as_slice() else {
            continue;
        };
        if !symref.is_empty() {
            continue;
        }
        let (name, remote) = if let Some(n) = refname.strip_prefix("refs/heads/") {
            (n, false)
        } else if let Some(n) = refname.strip_prefix("refs/remotes/") {
            (n, true)
        } else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let (mut ahead, mut behind, mut gone) = (None, None, false);
        // `ahead 2, behind 1`, `ahead 2`, `behind 1`, `gone` or empty (in step).
        for part in track.split(", ") {
            if let Some(n) = part.strip_prefix("ahead ") {
                ahead = n.trim().parse().ok();
            } else if let Some(n) = part.strip_prefix("behind ") {
                behind = n.trim().parse().ok();
            } else if part.trim() == "gone" {
                gone = true;
            }
        }
        let upstream = (!upstream.is_empty()).then(|| upstream.clone());
        if upstream.is_some() && !gone {
            ahead = ahead.or(Some(0));
            behind = behind.or(Some(0));
        }
        branches.push(GitBranch {
            name: name.to_owned(),
            refname: refname.clone(),
            remote,
            current: head == "*",
            upstream,
            ahead,
            behind,
            gone,
            time: time.parse().unwrap_or(0),
        });
    }
    branches
}

/// Checks the name of a branch (`main`, `feature/x`, `origin/main`) before it goes on a git
/// command line: never an option (`-…`), nothing git would read as a revision expression
/// (`@{-1}`, `x^`, `a..b`), and only names git allows for refs (`git check-ref-format`).
pub(crate) fn check_branch_name(name: &str) -> CmdResult<()> {
    let bad = name.is_empty()
        || name.len() > 255
        || name.starts_with('-')
        || name == "@"
        || name == "HEAD"
        || name.contains("..")
        || name.contains("@{")
        || name.contains("//")
        || name.starts_with('/')
        || name.ends_with('/')
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c))
        || name
            .split('/')
            .any(|c| c.starts_with('.') || c.to_ascii_lowercase().ends_with(".lock"));
    if bad {
        return Err(CmdError::invalid(format!(
            "“{name}” is not a valid branch name"
        )));
    }
    Ok(())
}

/// Checks a start point of a new branch: `HEAD`, a commit's full hash, or the full name of a
/// local or remote-tracking branch (`refs/heads/main`, `refs/remotes/origin/main`).
pub(crate) fn check_start_point(start: &str) -> CmdResult<()> {
    if start == "HEAD" || (matches!(start.len(), 40 | 64) && is_hex(start)) {
        return Ok(());
    }
    match start
        .strip_prefix("refs/heads/")
        .or_else(|| start.strip_prefix("refs/remotes/"))
    {
        Some(name) => check_branch_name(name),
        None => Err(CmdError::invalid("invalid start point")),
    }
}

/// The arguments (after `-C <root>`) that switch to local branch `branch`, or, with `start`,
/// create it there and switch to it (tracking `start` with `track`).
pub(crate) fn switch_args(
    branch: &str,
    start: Option<&str>,
    track: bool,
) -> CmdResult<Vec<String>> {
    check_branch_name(branch)?;
    let mut args: Vec<String> = ["switch", "-q", "--no-recurse-submodules"]
        .map(str::to_owned)
        .into();
    match start {
        None => {
            if track {
                return Err(CmdError::invalid("tracking needs a start point"));
            }
            // Never create a branch from a remote one of the same name unasked.
            args.push("--no-guess".to_owned());
            args.push(branch.to_owned());
        }
        Some(start) => {
            check_start_point(start)?;
            if track && !start.starts_with("refs/remotes/") {
                return Err(CmdError::invalid("only a remote branch can be tracked"));
            }
            args.push("-c".to_owned());
            args.push(branch.to_owned());
            args.push(if track { "--track" } else { "--no-track" }.to_owned());
            args.push(start.to_owned());
        }
    }
    Ok(args)
}

/// Whether git refused to switch branches because local changes (or untracked files) would be
/// overwritten.
pub(crate) fn would_overwrite(stderr: &str) -> bool {
    stderr.contains("would be overwritten by checkout")
        || stderr.contains("would be overwritten by switch")
        || stderr.contains("would be removed by checkout")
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
    git_error_lines(what, out, 8)
}

/// [`git_error`] with up to `lines` lines (what a failing hook printed).
fn git_error_lines(what: &str, out: &GitOutput, lines: usize) -> CmdError {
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
        .take(lines)
        .collect();
    let mut msg = msg.join("\n");
    let max = 250 * lines;
    if msg.len() > max {
        let mut end = max;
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
    /// The `git` program on this device, for a repository in a folder the user trusts: its
    /// hooks and filters run (see the module documentation).
    Trusted(PathBuf),
    /// Where a file source's files are: over an SSH connection (a host or a terminal
    /// session), or in a container.
    Remote(std::sync::Arc<dyn container_engine::exec::Exec>),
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
    /// Whether the repository's own code may run (hooks, filters): a trusted folder.
    pub(crate) fn trusted(&self) -> bool {
        matches!(self, Runner::Trusted(_))
    }

    /// This runner for the repository at `root`: in a trusted folder on this device, one that
    /// runs the repository's hooks and filters.
    fn for_repo(self, app: &AppHandle, root: &str) -> Self {
        match self {
            Runner::Local(git) if crate::trust::is_trusted(app, Path::new(root)) => {
                Runner::Trusted(git)
            }
            other => other,
        }
    }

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
        self.exec(extra, args, max, input, slow, true).await
    }

    /// [`Runner::run`] (slow) for a command that takes no paths from the user, without
    /// `--literal-pathspecs`: `git stash -u` cleans the stashed untracked files with the
    /// pathspec `:/` (the whole working tree), which a literal pathspec would not match.
    async fn run_without_paths(
        &self,
        extra: &[String],
        args: &[&str],
        max: usize,
    ) -> CmdResult<GitOutput> {
        self.exec(extra, args, max, None, true, false).await
    }

    async fn exec(
        &self,
        extra: &[String],
        args: &[&str],
        max: usize,
        input: Option<&str>,
        slow: bool,
        literal_pathspecs: bool,
    ) -> CmdResult<GitOutput> {
        if args.iter().chain(input.iter()).any(|a| a.contains('\0')) {
            return Err(CmdError::invalid("invalid path"));
        }
        let all: Vec<String> = hardening(literal_pathspecs, self.trusted())
            .into_iter()
            .chain(extra.iter().cloned())
            .chain(args.iter().map(|s| (*s).to_owned()))
            .collect();
        match self {
            Runner::Local(git) => {
                let timeout = if slow { SLOW_TIMEOUT } else { LOCAL_TIMEOUT };
                run_local(git, &all, max, input, timeout, false).await
            }
            Runner::Trusted(git) => {
                let timeout = if slow { HOOK_TIMEOUT } else { LOCAL_TIMEOUT };
                run_local(git, &all, max, input, timeout, true).await
            }
            Runner::Remote(exec) => {
                let opts = container_engine::exec::ExecOptions {
                    max_output: max + MAX_STDERR,
                    stdin: Some(remote_script(&all, input).into_bytes()),
                    timeout: Some(if slow { SLOW_TIMEOUT } else { REMOTE_TIMEOUT }),
                    env: Vec::new(),
                };
                match exec.output(&remote_sh::sh_s(), opts).await {
                    Ok(out) => Ok(GitOutput {
                        code: out.exit_status.and_then(|c| i32::try_from(c).ok()),
                        cut: out.stdout.len() > max,
                        stdout: out.stdout,
                        stderr: out.stderr,
                    }),
                    Err(container_engine::exec::ExecError::OutputLimit(_)) => Ok(GitOutput {
                        code: None,
                        cut: true,
                        ..GitOutput::default()
                    }),
                    Err(e) => Err(crate::net::map_exec(e)),
                }
            }
        }
    }
}

impl Runner {
    /// The files `names` in the repository's git folder `git_dir` (`MERGE_HEAD`,
    /// `rebase-merge/msgnum`…), in their order: `None` when one is not there, its text (at most
    /// `max` bytes; empty for a folder) when it is. Reads git's state, not the repository's
    /// files: one call on hosts.
    pub(crate) async fn state_files(
        &self,
        git_dir: &str,
        names: &[&str],
        max: usize,
    ) -> CmdResult<Vec<Option<String>>> {
        match self {
            Runner::Local(_) | Runner::Trusted(_) => {
                let dir = PathBuf::from(git_dir);
                let names: Vec<String> = names.iter().map(|n| (*n).to_owned()).collect();
                tokio::task::spawn_blocking(move || {
                    names
                        .iter()
                        .map(|n| read_state_file(&dir.join(n), max))
                        .collect()
                })
                .await
                .map_err(|e| CmdError::internal(e.to_string()))
            }
            Runner::Remote(exec) => {
                let script = state_script(git_dir, names, max);
                let out = exec
                    .output(
                        &remote_sh::sh_s(),
                        container_engine::exec::ExecOptions {
                            max_output: names.len() * (max + 2) + 1024,
                            stdin: Some(script.into_bytes()),
                            timeout: Some(REMOTE_TIMEOUT),
                            env: Vec::new(),
                        },
                    )
                    .await
                    .map_err(crate::net::map_exec)?;
                Ok(parse_state_files(&out.stdout, names.len()))
            }
        }
    }
}

/// The script of [`Runner::state_files`] on hosts (read by `sh -s`): per file `N` (not there),
/// `D` (a folder) or `F` and its text without NULs, each ended by a NUL.
pub(crate) fn state_script(git_dir: &str, names: &[&str], max: usize) -> String {
    use std::fmt::Write as _;
    let mut script = String::from("for f in");
    for n in names {
        let _ = write!(script, " {}", sh_quote(&format!("{git_dir}/{n}")));
    }
    let _ = writeln!(
        script,
        "; do if [ -d \"$f\" ]; then printf 'D\\0'; elif [ -f \"$f\" ]; then \
         printf F; head -c {max} -- \"$f\" | tr -d '\\000'; printf '\\0'; \
         else printf 'N\\0'; fi; done"
    );
    script
}

/// One of [`Runner::state_files`] on this device.
fn read_state_file(path: &Path, max: usize) -> Option<String> {
    use std::io::Read as _;
    let meta = std::fs::metadata(path).ok()?;
    if meta.is_dir() {
        return Some(String::new());
    }
    let mut buf = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(max as u64)
        .read_to_end(&mut buf)
        .ok()?;
    Some(text(&buf))
}

/// The output of [`state_script`].
pub(crate) fn parse_state_files(out: &[u8], n: usize) -> Vec<Option<String>> {
    let mut found: Vec<Option<String>> = out
        .split(|&b| b == 0)
        .take(n)
        .map(|rec| match rec.first() {
            Some(b'D') => Some(String::new()),
            Some(b'F') => Some(text(&rec[1..])),
            _ => None,
        })
        .collect();
    found.resize(n, None);
    found
}

/// [`HARDENING`] (without `--literal-pathspecs` unless `literal_pathspecs`; without what keeps
/// hooks from running in a `trusted` folder).
fn hardening(literal_pathspecs: bool, trusted: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(HARDENING.len());
    for s in HARDENING {
        if (*s == "--literal-pathspecs" && !literal_pathspecs) || (*s == NO_HOOKS && trusted) {
            // A `-c` option: its `-c` goes with it.
            if *s == NO_HOOKS {
                out.pop();
            }
            continue;
        }
        out.push((*s).to_owned());
    }
    out
}

/// The environment of git on this device: in a `trusted` folder, where hooks run the user's
/// tools, the login shell's (without the variables that point git elsewhere); otherwise only
/// [`KEPT_ENV`].
async fn local_env(trusted: bool) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = KEPT_ENV
        .iter()
        .filter_map(|k| std::env::var(k).ok().map(|v| ((*k).to_owned(), v)))
        .collect();
    if trusted {
        let shell = tokio::task::spawn_blocking(crate::shell_env::vars)
            .await
            .unwrap_or_default();
        let own = std::env::vars().filter(|(k, _)| !KEPT_ENV.contains(&k.as_str()));
        for (k, v) in own.chain(shell) {
            if UNSET_ENV.contains(&k.as_str()) || k.starts_with("GIT_CONFIG_") {
                continue;
            }
            env.retain(|(e, _)| *e != k);
            env.push((k, v));
        }
    }
    env
}

async fn run_local(
    git: &Path,
    args: &[String],
    max: usize,
    input: Option<&str>,
    timeout: Duration,
    trusted: bool,
) -> CmdResult<GitOutput> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt as _;
    let env = local_env(trusted).await;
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
    cmd.envs(env);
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
        FsSource::Remote { .. } | FsSource::Session { .. } | FsSource::Container { .. } => {
            remote_sh::exec(app, source).await?.map(Runner::Remote)
        }
    })
}

// --- Commands -----------------------------------------------------------------------------------

/// The status of the repository folder `dir` is in; `None` outside a repository (what
/// [`git_status`] reads, without what it keeps between calls).
#[cfg(test)]
pub(crate) async fn status(r: &Runner, dir: &str) -> CmdResult<Option<GitStatus>> {
    let Some(found) = find_repo(r, dir).await? else {
        return Ok(None);
    };
    status_in(r, &found).await.map(Some)
}

/// Where the repository a folder is in is (what `git rev-parse` says about the folder).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FoundRepo {
    /// The working tree's top folder, as git spells it.
    top: String,
    /// The root as the caller spells it (see [`root_of`]).
    root: String,
    /// The repository's git folder (absolute); empty when git did not say.
    git_dir: String,
}

/// The repository folder `dir` is in; `None` outside a repository.
async fn find_repo(r: &Runner, dir: &str) -> CmdResult<Option<FoundRepo>> {
    let found = r
        .git(
            &[],
            &[
                "-C",
                dir,
                "rev-parse",
                "--show-toplevel",
                "--show-prefix",
                "--absolute-git-dir",
            ],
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
    let git_dir = lines.next().unwrap_or_default().to_owned();
    let root = root_of(dir, prefix).unwrap_or_else(|| top.clone());
    Ok(Some(FoundRepo { top, root, git_dir }))
}

/// The status of repository `found`. Its filters are looked up every time: a filter the
/// repository's configuration adds must never run in a folder that is not trusted.
async fn status_in(r: &Runner, found: &FoundRepo) -> CmdResult<GitStatus> {
    let FoundRepo { top, root, git_dir } = found;
    let extra = filters_off(r, top).await?;
    let out = r
        .git(
            &extra,
            &[
                "-C",
                top,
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
    let operation = if git_dir.is_empty() {
        None
    } else {
        branch::operation(r, git_dir).await?
    };
    Ok(GitStatus {
        operation,
        root: root.clone(),
        commit: p.oid.as_deref().map(|o| o.chars().take(7).collect()),
        branch: p.branch,
        upstream: p.upstream,
        ahead: p.ahead,
        behind: p.behind,
        files: p.files,
        truncated: p.truncated,
    })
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

/// The `-c` options that turn off the filter drivers of the repository at `root` (none in a
/// trusted folder, where they run).
async fn filters_off(r: &Runner, root: &str) -> CmdResult<Vec<String>> {
    if r.trusted() {
        return Ok(Vec::new());
    }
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

/// Reads [`RepoConfig`]; refuses a repository that sets up hooks in its configuration. In a
/// trusted folder, filters and hooks run: there is nothing to turn off.
async fn repo_config(r: &Runner, root: &str) -> CmdResult<RepoConfig> {
    if r.trusted() {
        return Ok(RepoConfig {
            filters: Vec::new(),
            overrides: Vec::new(),
        });
    }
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

/// The hooks in folder `hooks` (set up: a known name, a file, executable where that exists).
fn hooks_in(hooks: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(hooks) else {
        return Vec::new();
    };
    let mut found: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|e| {
            let Ok(meta) = e.metadata() else {
                return false;
            };
            #[cfg(unix)]
            let runs = {
                use std::os::unix::fs::PermissionsExt as _;
                meta.permissions().mode() & 0o111 != 0
            };
            #[cfg(not(unix))]
            let runs = true;
            meta.is_file() && runs
        })
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|n| CLIENT_HOOKS.contains(&n.as_str()))
        .collect();
    found.sort();
    found
}

/// The folder git takes hooks from in the repository at `root` on this device: `core.hooksPath`
/// as the configuration sets it (not the value Termwire's own calls give it, `command` scope),
/// relative to `root`; else the repository's `hooks` folder.
async fn hooks_dir(r: &Runner, root: &str) -> CmdResult<Option<PathBuf>> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "config",
                "-z",
                "--show-scope",
                "--get-all",
                "core.hooksPath",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    // `<scope>\0<value>\0`…: the last one set outside this command line counts.
    let fields: Vec<String> = out.stdout.split(|&b| b == 0).map(text).collect();
    let set = fields
        .chunks(2)
        .filter(|c| c.len() == 2 && c[0] != "command")
        .map(|c| c[1].clone())
        .next_back();
    if let Some(path) = set.filter(|p| !p.is_empty()) {
        let path = if let Some(rest) = path.strip_prefix("~/") {
            dirs::home_dir().map_or_else(|| PathBuf::from(&path), |h| h.join(rest))
        } else {
            PathBuf::from(path)
        };
        return Ok(Some(Path::new(root).join(path)));
    }
    let common = r
        .git(
            &[],
            &["-C", root, "rev-parse", "--git-common-dir"],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let common = text(&common.stdout).trim().to_owned();
    if common.is_empty() {
        return Ok(None);
    }
    Ok(Some(Path::new(root).join(common).join("hooks")))
}

/// The hooks and filters of the repository at `root` (hooks only on this device).
pub(crate) async fn repo_code(r: &Runner, root: &str) -> CmdResult<GitRepoCode> {
    let cfg = r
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
    let filters = filter_names(&cfg.stdout);
    let mut hooks = Vec::new();
    if matches!(r, Runner::Local(_) | Runner::Trusted(_)) {
        if let Some(dir) = hooks_dir(r, root).await? {
            hooks = tokio::task::spawn_blocking(move || hooks_in(&dir))
                .await
                .unwrap_or_default();
        }
        if config_pairs(&cfg.stdout)
            .iter()
            .any(|(k, _)| k.starts_with("hook."))
        {
            hooks.push("config".to_owned());
        }
    }
    Ok(GitRepoCode {
        trusted: r.trusted(),
        can_trust: matches!(r, Runner::Local(_) | Runner::Trusted(_)),
        hooks,
        filters,
    })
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

/// The error of a failed commit: signing that needs a passphrase gets an explanation; in a
/// trusted folder, more of what a failing hook printed.
fn commit_error(out: &GitOutput, hooks: bool) -> CmdError {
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
    git_error_lines("commit", out, if hooks { 40 } else { 8 })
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
    let extra = commit_overrides(r, root, "false").await?;
    // Hooks run in trusted folders (`pre-commit`, `commit-msg`…).
    let mut args = vec!["-C", root, "commit", "-q"];
    if !r.trusted() {
        args.push("--no-verify");
    }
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
        return Err(commit_error(&out, r.trusted()));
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

/// The `-c` options of a command that makes commits in the repository at `root` (commit,
/// merge, rebase…): outside trusted folders, filters off and the signing programs from the
/// user's own and the system's configuration only; no automatic maintenance, no submodule
/// recursion, and `editor` as the editor (`false`: none, `:`: keep the message git proposes).
/// Refuses a repository that sets up hooks in its configuration outside trusted folders.
pub(crate) async fn commit_overrides(
    r: &Runner,
    root: &str,
    editor: &str,
) -> CmdResult<Vec<String>> {
    let cfg = repo_config(r, root).await?;
    // Signing programs from the system's and the user's own configuration only (outside
    // trusted folders).
    let mut user = Vec::new();
    for scope in ["--system", "--global"]
        .into_iter()
        .filter(|_| !r.trusted())
    {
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
    if !r.trusted() {
        extra.extend(signing_overrides(&user));
    }
    for o in [
        "gc.auto=0",
        "maintenance.auto=false",
        "submodule.recurse=false",
        &format!("core.editor={editor}"),
    ] {
        extra.push("-c".to_owned());
        extra.push(o.to_owned());
    }
    Ok(extra)
}

// --- Branches -----------------------------------------------------------------------------------

/// The local and remote-tracking branches of the repository at `root`, most recently committed
/// to first.
pub(crate) async fn branches(r: &Runner, root: &str) -> CmdResult<GitBranches> {
    let count = format!("--count={}", MAX_BRANCHES + 1);
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "for-each-ref",
                "--sort=-committerdate",
                &count,
                BRANCH_FORMAT,
                "refs/heads",
                "refs/remotes",
            ],
            MAX_HISTORY_OUTPUT,
        )
        .await?;
    if !out.ok() && !out.cut {
        return Err(git_error("for-each-ref", &out));
    }
    let mut branches = parse_branches(&out.stdout);
    let truncated = out.cut || branches.len() > MAX_BRANCHES;
    branches.truncate(MAX_BRANCHES);
    Ok(GitBranches {
        branches,
        truncated,
    })
}

/// `-c` options for commands that write the working tree and refs: no automatic maintenance,
/// no submodule recursion, no editor.
fn write_overrides(cfg: RepoConfig) -> Vec<String> {
    let mut extra = cfg.overrides;
    for o in [
        "gc.auto=0",
        "maintenance.auto=false",
        "core.editor=false",
        "submodule.recurse=false",
    ] {
        extra.push("-c".to_owned());
        extra.push(o.to_owned());
    }
    extra
}

/// Refuses when the repository configures filter drivers and checking out `rev` would write a
/// file that uses one (or changes which files do): with the drivers turned off, git would write
/// the wrong content (a Git LFS pointer instead of the file).
async fn refuse_filtered_checkout(
    r: &Runner,
    root: &str,
    filters: &[String],
    rev: &str,
) -> CmdResult<()> {
    if filters.is_empty() || rev == "HEAD" {
        return Ok(());
    }
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "diff",
                "--name-only",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                rev,
                "--",
            ],
            MAX_STATUS_OUTPUT,
        )
        .await?;
    if !out.ok() || out.cut {
        return Err(git_error("diff", &out));
    }
    let paths: Vec<String> = nul_paths(&out.stdout).collect();
    if paths
        .iter()
        .any(|p| p == ".gitattributes" || p.ends_with("/.gitattributes"))
    {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "the branches have different git attributes and the repository uses git filters \
             (such as Git LFS), which Termwire does not run: use a terminal",
        ));
    }
    refuse_filtered(r, root, filters, &paths).await
}

/// Switches the repository at `root` to local branch `branch`; with `start`, creates the
/// branch there first (tracking `start` with `track`). Never forces: when local changes would
/// be overwritten, nothing changes and the error's code is [`ErrorCode::Conflict`].
pub(crate) async fn switch_branch(
    r: &Runner,
    root: &str,
    branch: &str,
    start: Option<&str>,
    track: bool,
) -> CmdResult<()> {
    let args = switch_args(branch, start, track)?;
    let cfg = repo_config(r, root).await?;
    let target = if let Some(s) = start {
        s.to_owned()
    } else {
        let full = format!("refs/heads/{branch}");
        let found = r
            .git(
                &[],
                &["-C", root, "rev-parse", "--verify", "--quiet", &full],
                MAX_SMALL_OUTPUT,
            )
            .await?;
        if !found.ok() {
            return Err(CmdError::not_found(format!(
                "there is no branch “{branch}”"
            )));
        }
        full
    };
    if start.is_some() {
        // Git's own rules for new branch names.
        let ok = r
            .git(
                &[],
                &["-C", root, "check-ref-format", "--branch", branch],
                MAX_SMALL_OUTPUT,
            )
            .await?;
        if !ok.ok() {
            return Err(CmdError::invalid(format!(
                "“{branch}” is not a valid branch name"
            )));
        }
    }
    refuse_filtered_checkout(r, root, &cfg.filters, &target).await?;
    let extra = write_overrides(cfg);
    let mut all = vec!["-C", root];
    all.extend(args.iter().map(String::as_str));
    let out = r.run(&extra, &all, MAX_SMALL_OUTPUT, None, true).await?;
    if out.ok() {
        return Ok(());
    }
    let err = text(&out.stderr);
    if would_overwrite(&err) {
        let e = git_error("switch", &out);
        return Err(CmdError::new(ErrorCode::Conflict, e.message));
    }
    if err.contains("is not a git command") {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "switching branches needs git 2.23 or newer",
        ));
    }
    Err(git_error("switch", &out))
}

/// Stashes the local changes of the repository at `root`, with `untracked` also untracked files
/// (never ignored ones), as `git stash push -u` does. Returns the stash's abbreviated commit
/// hash, or `None` when there was nothing to stash.
pub(crate) async fn stash_push(
    r: &Runner,
    root: &str,
    message: &str,
    untracked: bool,
) -> CmdResult<Option<String>> {
    let message = message.lines().next().unwrap_or_default().trim();
    if message.len() > MAX_STASH_MESSAGE || message.contains('\0') {
        return Err(CmdError::invalid("invalid stash message"));
    }
    let cfg = repo_config(r, root).await?;
    if !cfg.filters.is_empty() {
        // Stashing writes the last commit's version of changed files back.
        let out = r
            .git(
                &[],
                &[
                    "-C",
                    root,
                    "diff",
                    "--name-only",
                    "-z",
                    "--no-renames",
                    "--no-ext-diff",
                    "--no-textconv",
                    "HEAD",
                    "--",
                ],
                MAX_STATUS_OUTPUT,
            )
            .await?;
        if !out.ok() || out.cut {
            return Err(git_error("diff", &out));
        }
        let paths: Vec<String> = nul_paths(&out.stdout).collect();
        refuse_filtered(r, root, &cfg.filters, &paths).await?;
    }
    let stash_ref = async || -> CmdResult<Option<String>> {
        let out = r
            .git(
                &[],
                &[
                    "-C",
                    root,
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    "--short",
                    "refs/stash",
                ],
                MAX_SMALL_OUTPUT,
            )
            .await?;
        Ok(out
            .ok()
            .then(|| text(&out.stdout).trim().to_owned())
            .filter(|s| !s.is_empty()))
    };
    let before = stash_ref().await?;
    let extra = write_overrides(cfg);
    let mut args = vec!["-C", root, "stash", "push", "-q"];
    if untracked {
        args.push("--include-untracked");
    }
    if !message.is_empty() {
        args.extend(["-m", message]);
    }
    let out = r.run_without_paths(&extra, &args, MAX_SMALL_OUTPUT).await?;
    if !out.ok() {
        return Err(git_error("stash", &out));
    }
    let after = stash_ref().await?;
    Ok(after.filter(|a| before.as_ref() != Some(a)))
}

fn check_path(path: &str) -> CmdResult<()> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Err(CmdError::invalid("invalid path"));
    }
    Ok(())
}

/// Where git runs for a write to the repository at `root`; an error when it cannot.
async fn need_runner(app: &AppHandle, source: &FsSource, root: &str) -> CmdResult<Runner> {
    runner(app, source)
        .await?
        .map(|r| r.for_repo(app, root))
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
    // Read every few seconds per folder shown (and by every window): requests for the same
    // folder share a reading, and where the folder's repository is is remembered a while.
    let key = format!("{source:?}\n{path}");
    status_cache::single_flight(
        &key,
        Box::pin(async {
            let Some(r) = runner(&app, &source).await? else {
                return Ok(None);
            };
            // Filters run in trusted folders: files they change are not shown as modified.
            let r = r.for_repo(&app, &path);
            if let Some(found) = status_cache::found(&key) {
                // (Moved or gone since: looked up again.)
                if let Ok(s) = status_in(&r, &found).await {
                    return Ok(Some(s));
                }
                status_cache::forget(&key);
            }
            let Some(found) = find_repo(&r, &path).await? else {
                return Ok(None);
            };
            status_cache::remember(&key, found.clone());
            status_in(&r, &found).await.map(Some)
        }),
    )
    .await
}

/// Watches repositories on this device for changes made outside Termwire: `owner` (a view of
/// the window) wants the repositories with working trees `roots` watched (none: nothing any
/// more). Changes come as the `git://changed` event ([`crate::git_watch::GitChanged`]), with
/// the roots as given here.
#[tauri::command]
#[specta::specta]
pub fn git_watch(
    app: AppHandle,
    window: tauri::Window,
    watch: tauri::State<'_, crate::git_watch::GitWatch>,
    owner: String,
    roots: Vec<String>,
) {
    let owner = format!("ui:{}:{owner}", window.label());
    let roots = roots.into_iter().map(std::path::PathBuf::from).collect();
    watch.set(&app, &owner, roots);
}

/// Stops the watching of repositories the window asked for before (it was loaded again).
#[tauri::command]
#[specta::specta]
pub fn git_watch_reset(
    app: AppHandle,
    window: tauri::Window,
    watch: tauri::State<'_, crate::git_watch::GitWatch>,
) {
    watch.forget(&app, &format!("ui:{}:", window.label()));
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
    stage(&need_runner(&app, &source, &root).await?, &root, &paths).await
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
    unstage(&need_runner(&app, &source, &root).await?, &root, &paths).await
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
    discard(&need_runner(&app, &source, &root).await?, &root, &paths).await
}

/// Commits what is staged in the repository at `root` with `message`, or amends the last
/// commit (`amend`; an empty message keeps its message). Hooks run only in trusted folders.
/// Returns the new commit's abbreviated hash.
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
    commit(
        &need_runner(&app, &source, &root).await?,
        &root,
        &message,
        amend,
    )
    .await
}

/// The hooks and filter drivers of the repository at `root`, and whether they run there (its
/// folder is trusted).
#[tauri::command]
#[specta::specta]
pub async fn git_repo_code(
    app: AppHandle,
    source: FsSource,
    root: String,
) -> CmdResult<GitRepoCode> {
    check_path(&root)?;
    let Some(r) = runner(&app, &source).await? else {
        return Ok(GitRepoCode::default());
    };
    repo_code(&r.for_repo(&app, &root), &root).await
}

/// The local and remote-tracking branches of the repository at `root` (at most 2000, most
/// recently committed to first), with the upstream of each local branch and how far apart they
/// are.
#[tauri::command]
#[specta::specta]
pub async fn git_branches(
    app: AppHandle,
    source: FsSource,
    root: String,
) -> CmdResult<GitBranches> {
    check_path(&root)?;
    branches(&need_runner(&app, &source, &root).await?, &root).await
}

/// Switches the repository at `root` to local branch `branch`. With `start` (`HEAD` or the full
/// name of a branch: `refs/heads/main`, `refs/remotes/origin/main`) the branch is created there
/// first, tracking `start` with `track` (a remote branch). Never forces: when local changes
/// would be overwritten nothing changes and the error's code is `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn git_switch(
    app: AppHandle,
    source: FsSource,
    root: String,
    branch: String,
    start: Option<String>,
    track: bool,
) -> CmdResult<()> {
    check_path(&root)?;
    switch_branch(
        &need_runner(&app, &source, &root).await?,
        &root,
        &branch,
        start.as_deref(),
        track,
    )
    .await
}

/// Stashes the local changes of the repository at `root` with `message` (git's when empty),
/// with `untracked` also untracked files. Returns the stash's abbreviated commit hash; `None`
/// when nothing was stashed.
#[tauri::command]
#[specta::specta]
pub async fn git_stash_push(
    app: AppHandle,
    source: FsSource,
    root: String,
    message: String,
    untracked: bool,
) -> CmdResult<Option<String>> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    stash_push(&r, &root, &message, untracked).await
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
            conflict: (unstaged == Some(GitChange::Conflicted))
                .then_some(conflict::GitConflict::BothModified),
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
    fn parses_branches() {
        let out = b"refs/heads/main\0*\0origin/main\0ahead 2, behind 1\x001700000000\0\n\
refs/heads/feature/x\0 \0\0\x001600000000\0\n\
refs/heads/old\0 \0origin/old\0gone\x001500000000\0\n\
refs/heads/even\0 \0origin/even\0\x001400000000\0\n\
refs/remotes/origin/HEAD\0 \0\0\x001700000000\0refs/remotes/origin/main\n\
refs/remotes/origin/main\0 \0\0\x001700000000\0\n\
refs/tags/v1\0 \0\0\x001\0\n\
garbage\n\
refs/remotes/origin/cut\0 \0";
        let b = parse_branches(out);
        let names: Vec<&str> = b.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["main", "feature/x", "old", "even", "origin/main"]
        );
        assert!(b[0].current && !b[0].remote);
        assert_eq!(b[0].upstream.as_deref(), Some("origin/main"));
        assert_eq!((b[0].ahead, b[0].behind), (Some(2), Some(1)));
        assert_eq!(b[0].time, 1_700_000_000);
        assert_eq!((b[1].upstream.as_ref(), b[1].ahead), (None, None));
        assert!(b[2].gone && b[2].ahead.is_none());
        assert_eq!((b[3].ahead, b[3].behind), (Some(0), Some(0)));
        assert!(b[4].remote && !b[4].current);
        assert_eq!(b[4].refname, "refs/remotes/origin/main");
        assert!(parse_branches(b"").is_empty());
    }

    #[test]
    fn checks_branch_names() {
        for ok in ["main", "feature/x", "fix-1.2", "origin/main", "ü/ñ", "a@b"] {
            assert!(check_branch_name(ok).is_ok(), "{ok:?}");
        }
        for bad in [
            "", "-f", "--force", "@", "HEAD", "a..b", "@{-1}", "x@{u}", "a b", "a\tb", "a\nb",
            "a\0b", "x^", "x~1", "a:b", "a?", "a*", "a[b", "a\\b", "/a", "a/", "a//b", ".a",
            "a/.b", "a.", "a.lock", "a.lock/b",
        ] {
            assert!(check_branch_name(bad).is_err(), "{bad:?}");
        }
        assert!(check_start_point("HEAD").is_ok());
        assert!(check_start_point("refs/heads/main").is_ok());
        assert!(check_start_point("refs/remotes/origin/main").is_ok());
        assert!(check_start_point(&"a1".repeat(20)).is_ok());
        for bad in [
            "main",
            "a1b2c3d",
            "refs/tags/v1",
            "refs/heads/-x",
            "refs/heads/",
            "HEAD~1",
        ] {
            assert!(check_start_point(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn builds_switch_arguments() {
        let a = switch_args("main", None, false).expect("args");
        assert_eq!(
            a,
            vec![
                "switch",
                "-q",
                "--no-recurse-submodules",
                "--no-guess",
                "main"
            ]
        );
        let a = switch_args("feat", Some("refs/remotes/origin/feat"), true).expect("args");
        assert_eq!(
            a,
            vec![
                "switch",
                "-q",
                "--no-recurse-submodules",
                "-c",
                "feat",
                "--track",
                "refs/remotes/origin/feat"
            ]
        );
        let a = switch_args("new", Some("HEAD"), false).expect("args");
        assert_eq!(a[3..], ["-c", "new", "--no-track", "HEAD"]);
        // Options and revision expressions never get through.
        assert!(switch_args("-f", None, false).is_err());
        assert!(switch_args("--orphan", None, false).is_err());
        assert!(switch_args("main", None, true).is_err());
        assert!(switch_args("x", Some("--force"), false).is_err());
        assert!(switch_args("x", Some("refs/heads/main"), true).is_err());
        assert!(switch_args("x", Some("main~2"), false).is_err());
    }

    #[test]
    fn recognizes_overwrite_errors() {
        assert!(would_overwrite(
            "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\n"
        ));
        assert!(would_overwrite(
            "error: The following untracked working tree files would be overwritten by checkout:\n"
        ));
        assert!(!would_overwrite("fatal: invalid reference: x\n"));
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
        let e = commit_error(&out, false);
        assert_eq!(e.code, ErrorCode::Authentication);
        assert!(e.message.contains("passphrase"));
        let out = GitOutput {
            code: Some(1),
            stdout: b"On branch main\nnothing to commit, working tree clean\n".to_vec(),
            stderr: b"\n".to_vec(),
            ..GitOutput::default()
        };
        assert!(
            commit_error(&out, false)
                .message
                .contains("nothing to commit")
        );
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
    pub(super) fn setup(git: &Path, dir: &Path, args: &[&str]) {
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

    #[tokio::test]
    async fn switches_branches_in_a_real_repository() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("repo");
        std::fs::create_dir_all(&dir).expect("mkdir");
        let root = dir.to_str().expect("utf-8");
        let r = Runner::Local(git.clone());
        setup(&git, &dir, &["init", "-q"]);
        setup(&git, &dir, &["config", "user.name", "Ada"]);
        setup(&git, &dir, &["config", "user.email", "ada@example.com"]);
        setup(&git, &dir, &["config", "commit.gpgsign", "false"]);
        setup(&git, &dir, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.join("a.txt"), "main\n").expect("write");
        setup(&git, &dir, &["add", "a.txt"]);
        setup(&git, &dir, &["commit", "-q", "-m", "first"]);
        // A branch that changes a.txt, and a remote-tracking branch.
        setup(&git, &dir, &["branch", "feat"]);
        setup(&git, &dir, &["checkout", "-q", "feat"]);
        std::fs::write(dir.join("a.txt"), "feat\n").expect("write");
        setup(&git, &dir, &["commit", "-q", "-am", "feat"]);
        setup(&git, &dir, &["checkout", "-q", "main"]);
        setup(&git, &dir, &["config", "remote.origin.url", "/nonexistent"]);
        setup(
            &git,
            &dir,
            &[
                "config",
                "remote.origin.fetch",
                "+refs/heads/*:refs/remotes/origin/*",
            ],
        );
        setup(
            &git,
            &dir,
            &["update-ref", "refs/remotes/origin/rem", "HEAD"],
        );
        // Hooks never run (post-checkout).
        let marker = tmp.path().join("ran");
        evil_script(&dir.join(".git/hooks/post-checkout"), &marker);
        let current =
            async |r: &Runner| status(r, root).await.expect("status").expect("repo").branch;

        let list = branches(&r, root).await.expect("branches");
        assert!(!list.truncated);
        let names: Vec<&str> = list.branches.iter().map(|b| b.name.as_str()).collect();
        assert!(
            names.contains(&"main") && names.contains(&"feat"),
            "{names:?}"
        );
        assert!(names.contains(&"origin/rem"));
        assert!(list.branches.iter().any(|b| b.name == "main" && b.current));

        // Switch; a branch that does not exist is not created from a remote one.
        switch_branch(&r, root, "feat", None, false)
            .await
            .expect("switch");
        assert_eq!(current(&r).await.as_deref(), Some("feat"));
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).expect("read"),
            "feat\n"
        );
        let e = switch_branch(&r, root, "rem", None, false)
            .await
            .expect_err("no local branch");
        assert_eq!(e.code, ErrorCode::NotFound);
        assert!(switch_branch(&r, root, "-f", None, false).await.is_err());

        // A tracking branch from the remote one, and a new branch from HEAD.
        switch_branch(&r, root, "rem", Some("refs/remotes/origin/rem"), true)
            .await
            .expect("track");
        assert_eq!(current(&r).await.as_deref(), Some("rem"));
        let list = branches(&r, root).await.expect("branches");
        let rem = list
            .branches
            .iter()
            .find(|b| b.name == "rem")
            .expect("listed");
        assert_eq!(rem.upstream.as_deref(), Some("origin/rem"));
        switch_branch(&r, root, "topic/new", Some("HEAD"), false)
            .await
            .expect("create");
        assert_eq!(current(&r).await.as_deref(), Some("topic/new"));
        let e = switch_branch(&r, root, "bad..name", Some("HEAD"), false).await;
        assert_eq!(e.expect_err("invalid").code, ErrorCode::Invalid);
        let e = switch_branch(&r, root, "feat", Some("HEAD"), false).await;
        assert!(e.expect_err("exists").message.contains("already exists"));

        // Local changes that would be overwritten: refused, nothing changes.
        std::fs::write(dir.join("a.txt"), "mine\n").expect("write");
        std::fs::write(dir.join("new.txt"), "untracked\n").expect("write");
        let e = switch_branch(&r, root, "feat", None, false)
            .await
            .expect_err("dirty");
        assert_eq!(e.code, ErrorCode::Conflict, "{}", e.message);
        assert!(e.message.contains("a.txt"), "{}", e.message);
        assert_eq!(current(&r).await.as_deref(), Some("topic/new"));
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).expect("read"),
            "mine\n"
        );

        // Stash (untracked files too), then switch; the stash brings everything back.
        let stash = stash_push(&r, root, "termwire: switching to feat\nmore", true)
            .await
            .expect("stash")
            .expect("stashed");
        assert!(is_hex(&stash), "{stash}");
        assert!(!dir.join("new.txt").exists());
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).expect("read"),
            "main\n"
        );
        assert_eq!(
            stash_push(&r, root, "again", true).await.expect("nothing"),
            None
        );
        switch_branch(&r, root, "feat", None, false)
            .await
            .expect("switch");
        assert_eq!(current(&r).await.as_deref(), Some("feat"));
        assert!(!marker.exists(), "repository code ran");
        setup(
            &git,
            &dir,
            &[
                "-c",
                "core.hooksPath=/dev/null",
                "checkout",
                "-q",
                "topic/new",
            ],
        );
        setup(&git, &dir, &["stash", "pop", "-q"]);
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).expect("read"),
            "mine\n"
        );
        assert!(dir.join("new.txt").exists());
    }

    #[test]
    fn trusted_folders_keep_hooks() {
        let plain = hardening(true, false);
        assert!(plain.windows(2).any(|w| w[0] == "-c" && w[1] == NO_HOOKS));
        let trusted = hardening(true, true);
        assert!(!trusted.iter().any(|a| a == NO_HOOKS));
        // Every other `-c` keeps its value, nothing else goes.
        assert_eq!(trusted.len(), plain.len() - 2);
        assert!(
            trusted
                .iter()
                .enumerate()
                .all(|(i, a)| a != "-c" || trusted.get(i + 1).is_some_and(|v| v.contains('=')))
        );
        assert!(
            !hardening(false, true)
                .iter()
                .any(|a| a == "--literal-pathspecs")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn runs_hooks_and_filters_only_in_trusted_folders() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("repo");
        std::fs::create_dir_all(&dir).expect("mkdir");
        let root = dir.to_str().expect("utf-8");
        setup(&git, &dir, &["init", "-q"]);
        setup(&git, &dir, &["config", "user.name", "Ada"]);
        setup(&git, &dir, &["config", "user.email", "ada@example.com"]);
        setup(&git, &dir, &["config", "commit.gpgsign", "false"]);
        // A filter that upper-cases what is staged, for *.up files.
        setup(&git, &dir, &["config", "filter.up.clean", "tr a-z A-Z"]);
        std::fs::write(dir.join(".gitattributes"), "*.up filter=up\n").expect("write");
        std::fs::write(dir.join("a.up"), "hello\n").expect("write");
        let marker = tmp.path().join("pre-commit-ran");
        evil_script(&dir.join(".git/hooks/pre-commit"), &marker);
        let plain = Runner::Local(git.clone());
        let trusted = Runner::Trusted(git.clone());

        // Not trusted: the filter is refused, the hook does not run.
        let e = stage(&plain, root, &["a.up".to_owned()])
            .await
            .expect_err("filtered");
        assert!(e.message.contains("filter"), "{}", e.message);
        stage(&plain, root, &[".gitattributes".to_owned()])
            .await
            .expect("stage");
        commit(&plain, root, "attributes", false)
            .await
            .expect("commit");
        assert!(!marker.exists(), "no hook outside trusted folders");

        // Trusted: the filter cleans, the hook runs.
        stage(&trusted, root, &["a.up".to_owned()])
            .await
            .expect("stage with the filter");
        let staged = original(&trusted, &format!("{root}/a.up"), GitRev::Index)
            .await
            .expect("index")
            .expect("staged");
        assert_eq!(staged, "HELLO\n");
        commit(&trusted, root, "filtered", false)
            .await
            .expect("commit");
        assert!(marker.exists(), "the pre-commit hook ran");

        // A hook that fails stops the commit, and says why.
        std::fs::write(
            dir.join(".git/hooks/pre-commit"),
            "#!/bin/sh\necho 'lint: 2 problems' >&2\nexit 1\n",
        )
        .expect("write");
        std::fs::write(dir.join("b.txt"), "b\n").expect("write");
        stage(&trusted, root, &["b.txt".to_owned()])
            .await
            .expect("stage");
        let e = commit(&trusted, root, "blocked", false)
            .await
            .expect_err("hook failed");
        assert!(e.message.contains("lint: 2 problems"), "{}", e.message);
        // Not trusted: committed without it.
        commit(&plain, root, "unchecked", false)
            .await
            .expect("commit");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn lists_the_hooks_and_filters_of_a_repository() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("repo");
        std::fs::create_dir_all(&dir).expect("mkdir");
        let root = dir.to_str().expect("utf-8");
        setup(&git, &dir, &["init", "-q"]);
        setup(
            &git,
            &dir,
            &["config", "filter.lfs.clean", "git-lfs clean -- %f"],
        );
        let marker = tmp.path().join("x");
        evil_script(&dir.join(".git/hooks/pre-push"), &marker);
        evil_script(&dir.join(".git/hooks/commit-msg"), &marker);
        // Samples and files that do not run are not hooks.
        std::fs::write(dir.join(".git/hooks/pre-rebase"), "#!/bin/sh\n").expect("write");
        evil_script(&dir.join(".git/hooks/notes.txt"), &marker);
        let code = repo_code(&Runner::Local(git.clone()), root)
            .await
            .expect("code");
        assert_eq!(code.hooks, ["commit-msg", "pre-push"]);
        assert_eq!(code.filters, ["lfs"]);
        assert!(code.can_trust && !code.trusted);
        // core.hooksPath (husky and the like) is where the hooks are.
        std::fs::create_dir_all(dir.join(".husky")).expect("mkdir");
        evil_script(&dir.join(".husky/pre-commit"), &marker);
        setup(&git, &dir, &["config", "core.hooksPath", ".husky"]);
        let code = repo_code(&Runner::Trusted(git.clone()), root)
            .await
            .expect("code");
        assert_eq!(code.hooks, ["pre-commit"]);
        assert!(code.trusted);
    }
}
