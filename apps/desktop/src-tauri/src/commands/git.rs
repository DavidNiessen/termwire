// SPDX-License-Identifier: GPL-3.0-or-later
//! Git for the editor, read-only: the branch and changed files of the repository a folder is
//! in ([`git_status`]) and a file's committed or staged text for comparisons ([`git_original`]).
//!
//! Git runs as the `git` program: on this device as a child process, on hosts (and terminal
//! sessions) over an exec channel of the existing SSH connection. A repository is someone
//! else's code, so git is run so that nothing in it can execute: no fsmonitor, hooks, pager,
//! clean/smudge filters, textconv or diff drivers, no network (lazy fetches of partial clones),
//! no prompts, no optional locks (the index is never written), and an environment without the
//! variables that would point git elsewhere. User strings are never passed as options: paths
//! go after `-C` or inside a `<rev>:<path>` argument.

use crate::commands::files::FsSource;
use crate::error::{CmdError, CmdResult};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Manager};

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
const LOCAL_TIMEOUT: Duration = Duration::from_secs(15);
const REMOTE_TIMEOUT: Duration = Duration::from_secs(20);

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

// --- Running git --------------------------------------------------------------------------------

/// Options before the subcommand of every git call (see the module documentation).
const HARDENING: &[&str] = &[
    "--no-pager",
    "--no-optional-locks",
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

/// Quotes `s` for a POSIX shell.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The script run on a host for `git <args>` (read by `sh -s`, whatever the login shell is).
fn remote_script(args: &[String]) -> String {
    use std::fmt::Write as _;
    let mut s = format!("unset {}\n", UNSET_ENV.join(" "));
    for (k, v) in GIT_ENV {
        let _ = writeln!(s, "{k}={}; export {k}", sh_quote(v));
    }
    s.push_str("command -v git >/dev/null 2>&1 || exit 127\nexec git");
    for a in args {
        s.push(' ');
        s.push_str(&sh_quote(a));
    }
    s.push_str(" </dev/null\n");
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
        if args.iter().any(|a| a.contains('\0')) {
            return Err(CmdError::invalid("invalid path"));
        }
        let all: Vec<String> = HARDENING
            .iter()
            .map(|s| (*s).to_owned())
            .chain(extra.iter().cloned())
            .chain(args.iter().map(|s| (*s).to_owned()))
            .collect();
        match self {
            Runner::Local(git) => run_local(git, &all, max).await,
            Runner::Ssh(conn) => {
                let opts = ssh_engine::ExecOptions {
                    max_output: max + MAX_STDERR,
                    stdin: Some(remote_script(&all).into_bytes()),
                    timeout: Some(REMOTE_TIMEOUT),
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

async fn run_local(git: &Path, args: &[String], max: usize) -> CmdResult<GitOutput> {
    use std::process::Stdio;
    let mut cmd = tokio::process::Command::new(git);
    cmd.args(args)
        .env_clear()
        .stdin(Stdio::null())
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
    let run = async {
        let ((out, cut), (err, _)) = tokio::join!(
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
    tokio::time::timeout(LOCAL_TIMEOUT, run)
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
        FsSource::Remote { host_id } => {
            let pool = app.state::<crate::net::ConnectionPool>();
            Some(Runner::Ssh(pool.get(app, host_id).await?))
        }
        FsSource::Session { session_id } => app
            .state::<crate::commands::complete::CompletionState>()
            .session_conn(session_id)
            .map(Runner::Ssh),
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
    let out = r
        .git(&[], &["-C", dir, "cat-file", "blob", &spec], MAX_ORIGINAL)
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

fn check_path(path: &str) -> CmdResult<()> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Err(CmdError::invalid("invalid path"));
    }
    Ok(())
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
        let s = remote_script(&["-C".into(), "/tmp/it's here".into(), "status".into()]);
        assert!(s.contains(r"exec git '-C' '/tmp/it'\''s here' 'status' </dev/null"));
        assert!(s.starts_with("unset GIT_DIR "));
        assert!(s.contains("GIT_TERMINAL_PROMPT='0'; export GIT_TERMINAL_PROMPT"));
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
}
