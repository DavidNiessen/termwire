// SPDX-License-Identifier: GPL-3.0-or-later
//! The history of a repository: its commits, newest first in topological order, with their
//! parents (to draw the graph) and the branches and tags that point at them ([`git_log`]), and
//! what one commit is: its whole message, who made it and when, and the files it changed
//! ([`git_commit_show`]). The texts of those files are [`super::git_original_at`]'s. And what a
//! branch has that another does not, as a pull request would show it ([`git_compare`]).

use serde::Serialize;
use specta::Type;

use super::{
    CmdError, CmdResult, FsSource, GitChange, MAX_FILES, MAX_HISTORY_OUTPUT, MAX_SMALL_OUTPUT,
    MAX_STATUS_OUTPUT, Runner, change, check_path, check_start_point, git_error, is_hex,
    need_runner, text,
};
use crate::error::ErrorCode;

/// Most commits one [`git_log`] call lists.
const MAX_LOG_PAGE: u32 = 500;
/// Most commits [`git_log`] goes back (`skip` + `limit`).
const MAX_LOG_DEPTH: u32 = 100_000;
/// Longest commit message returned.
const MAX_MESSAGE: usize = 64 * 1024;

/// What kind of ref points at a commit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitRefKind {
    /// A detached `HEAD`.
    Head,
    Branch,
    Remote,
    Tag,
}

/// A branch or tag that points at a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
    /// Its short name (`main`, `origin/main`, `v1.0`; `HEAD`).
    pub name: String,
    pub kind: GitRefKind,
    /// The branch `HEAD` is on.
    pub current: bool,
}

/// A commit of the history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    /// Its full hash.
    pub commit: String,
    /// Its parents' full hashes (none for a first commit, several for a merge).
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    /// When the author made it (seconds since 1970).
    pub time: u32,
    /// The first line of its message.
    pub subject: String,
    pub refs: Vec<GitRef>,
}

/// A page of the history.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitLog {
    pub commits: Vec<GitCommit>,
    /// There are older commits.
    pub more: bool,
}

/// A file a commit changed (against its first parent).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    /// Relative to the repository root, with `/` separators.
    pub path: String,
    /// Where a renamed or copied file came from.
    pub orig_path: Option<String>,
    pub change: GitChange,
}

/// One commit, all of it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetail {
    pub commit: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub time: u32,
    /// Who committed it, when it is not the author.
    pub committer: Option<String>,
    pub committer_email: Option<String>,
    pub commit_time: u32,
    /// The whole message.
    pub message: String,
    pub files: Vec<GitCommitFile>,
    pub truncated: bool,
}

/// The refs of `%D` with `--decorate=full`: `HEAD -> refs/heads/main, tag: refs/tags/v1,
/// refs/remotes/origin/main` (or a lone `HEAD` when it is detached).
fn parse_refs(decoration: &str) -> Vec<GitRef> {
    let mut refs = Vec::new();
    for part in decoration
        .split(", ")
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        let (current, full) = match part.strip_prefix("HEAD -> ") {
            Some(rest) => (true, rest),
            None => (false, part),
        };
        let full = full.strip_prefix("tag: ").unwrap_or(full);
        let (kind, name) = if full == "HEAD" {
            (GitRefKind::Head, "HEAD")
        } else if let Some(n) = full.strip_prefix("refs/heads/") {
            (GitRefKind::Branch, n)
        } else if let Some(n) = full.strip_prefix("refs/remotes/") {
            // `origin/HEAD` says which branch the remote's default is: not one of its own.
            if n.ends_with("/HEAD") {
                continue;
            }
            (GitRefKind::Remote, n)
        } else if let Some(n) = full.strip_prefix("refs/tags/") {
            (GitRefKind::Tag, n)
        } else {
            continue;
        };
        refs.push(GitRef {
            name: name.to_owned(),
            kind,
            current,
        });
    }
    refs
}

/// The format [`parse_log`] reads (records split by NUL with `-z`).
const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s";

/// Parses `git log -z` output in [`LOG_FORMAT`].
fn parse_log(out: &str) -> Vec<GitCommit> {
    out.split('\0')
        .filter_map(|entry| {
            let mut f = entry.trim_start_matches('\n').split('\u{1f}');
            let commit = f.next()?.to_owned();
            if !is_hex(&commit) {
                return None;
            }
            let parents = f
                .next()?
                .split_whitespace()
                .filter(|p| is_hex(p))
                .map(str::to_owned)
                .collect();
            let author = f.next()?.to_owned();
            let email = f.next()?.to_owned();
            let time = f.next()?.trim().parse().unwrap_or(0);
            let refs = parse_refs(f.next()?);
            let subject = f.next().unwrap_or_default().trim_end().to_owned();
            Some(GitCommit {
                commit,
                parents,
                author,
                email,
                time,
                subject,
                refs,
            })
        })
        .collect()
}

/// The commits of the repository at `root`, newest first in topological order (children before
/// their parents): with `all`, of every branch, remote branch and tag; else of `HEAD` and its
/// upstream. `skip` and `limit` (at most 500) page through them.
pub(crate) async fn log(
    r: &Runner,
    root: &str,
    all: bool,
    skip: u32,
    limit: u32,
) -> CmdResult<GitLog> {
    let limit = limit.clamp(1, MAX_LOG_PAGE);
    if skip > MAX_LOG_DEPTH {
        return Err(CmdError::invalid("too far back in the history"));
    }
    // One more than asked: whether there are older ones.
    let count = format!("--max-count={}", limit + 1);
    let skip_arg = format!("--skip={skip}");
    let mut args = vec![
        "-C",
        root,
        "log",
        "-z",
        "--no-show-signature",
        "--no-color",
        "--topo-order",
        "--decorate=full",
        "--decorate-refs=refs/heads/",
        "--decorate-refs=refs/remotes/",
        "--decorate-refs=refs/tags/",
        "--decorate-refs=HEAD",
        LOG_FORMAT,
        &count,
        &skip_arg,
    ];
    // A repository without commits (an unborn `HEAD`) has no history of its own.
    let born = r
        .git(
            &[],
            &[
                "-C",
                root,
                "rev-parse",
                "--verify",
                "--quiet",
                "HEAD^{commit}",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?
        .ok();
    let upstream;
    if all {
        args.extend(["--branches", "--remotes", "--tags"]);
        if born {
            args.push("HEAD");
        }
    } else {
        if !born {
            return Ok(GitLog {
                commits: Vec::new(),
                more: false,
            });
        }
        args.push("HEAD");
        upstream = upstream_of_head(r, root).await?;
        if let Some(u) = &upstream {
            args.push(u);
        }
    }
    args.push("--");
    let out = r.git(&[], &args, MAX_HISTORY_OUTPUT).await?;
    if !out.ok() && !out.cut {
        return Err(git_error("log", &out));
    }
    let mut commits = parse_log(&text(&out.stdout));
    if out.cut {
        // The last one may be cut off.
        commits.pop();
    }
    let more = out.cut || commits.len() > limit as usize;
    commits.truncate(limit as usize);
    Ok(GitLog { commits, more })
}

/// The full name of the upstream of the branch `HEAD` is on, if it has one.
async fn upstream_of_head(r: &Runner, root: &str) -> CmdResult<Option<String>> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "rev-parse",
                "--verify",
                "--quiet",
                "--symbolic-full-name",
                "@{upstream}",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    Ok(out
        .ok()
        .then(|| text(&out.stdout).trim().to_owned())
        .filter(|u| u.starts_with("refs/remotes/") || u.starts_with("refs/heads/")))
}

/// The changes of `git diff-tree -r -z --name-status -M` output.
fn parse_changes(out: &[u8]) -> Vec<GitCommitFile> {
    let mut fields = out.split(|&b| b == 0).filter(|f| !f.is_empty());
    let mut files = Vec::new();
    while let Some(status) = fields.next() {
        let Some(c) = status.first().copied().and_then(change) else {
            continue;
        };
        let two = matches!(c, GitChange::Renamed | GitChange::Copied);
        let first = fields.next();
        let second = if two { fields.next() } else { None };
        match (first, second) {
            (Some(from), Some(to)) if two => files.push(GitCommitFile {
                path: text(to),
                orig_path: Some(text(from)),
                change: c,
            }),
            (Some(path), _) => files.push(GitCommitFile {
                path: text(path),
                orig_path: None,
                change: c,
            }),
            _ => break,
        }
    }
    files
}

fn check_commit(commit: &str) -> CmdResult<()> {
    if !(7..=64).contains(&commit.len()) || !is_hex(commit) {
        return Err(CmdError::invalid("invalid commit"));
    }
    Ok(())
}

/// Commit `commit` of the repository at `root`: its message, author, committer and the files
/// it changed against its first parent (all its files for a first commit).
pub(crate) async fn show(r: &Runner, root: &str, commit: &str) -> CmdResult<GitCommitDetail> {
    check_commit(commit)?;
    let spec = format!("{commit}^{{commit}}");
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "show",
                "-s",
                "--no-show-signature",
                "--no-color",
                "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B",
                &spec,
                "--",
            ],
            MAX_MESSAGE + MAX_SMALL_OUTPUT,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("show", &out));
    }
    let raw = text(&out.stdout);
    let mut f = raw.splitn(9, '\u{1f}');
    let mut next = || f.next().unwrap_or_default().to_owned();
    let full = next();
    let parents: Vec<String> = next()
        .split_whitespace()
        .filter(|p| is_hex(p))
        .map(str::to_owned)
        .collect();
    let author = next();
    let email = next();
    let time = next().trim().parse().unwrap_or(0);
    let committer = next();
    let committer_email = next();
    let commit_time = next().trim().parse().unwrap_or(0);
    let mut message = next().trim_end().to_owned();
    if message.len() > MAX_MESSAGE {
        let mut end = MAX_MESSAGE;
        while !message.is_char_boundary(end) {
            end -= 1;
        }
        message.truncate(end);
    }
    if !is_hex(&full) {
        return Err(CmdError::invalid("not a commit"));
    }
    let mut args = vec![
        "-C",
        root,
        "diff-tree",
        "-r",
        "-z",
        "--name-status",
        "-M",
        "--no-ext-diff",
        "--no-textconv",
    ];
    match parents.first() {
        Some(p) => args.extend([p.as_str(), full.as_str()]),
        None => args.extend(["--root", full.as_str()]),
    }
    args.push("--");
    let diff = r.git(&[], &args, MAX_STATUS_OUTPUT).await?;
    if !diff.ok() && !diff.cut {
        return Err(git_error("diff-tree", &diff));
    }
    let mut files = parse_changes(&diff.stdout);
    if diff.cut {
        files.pop();
    }
    let truncated = diff.cut || files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    let same = committer == author && committer_email == email;
    Ok(GitCommitDetail {
        commit: full,
        parents,
        author,
        email,
        time,
        committer: (!same).then_some(committer),
        committer_email: (!same).then_some(committer_email),
        commit_time,
        message,
        files,
        truncated,
    })
}

/// A page of the history of the repository at `root` (see [`log`]).
#[tauri::command]
#[specta::specta]
pub async fn git_log(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    all: bool,
    skip: u32,
    limit: u32,
) -> CmdResult<GitLog> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    log(&r, &root, all, skip, limit).await
}

/// Commit `commit` of the repository at `root`: its message, who made it and the files it
/// changed.
#[tauri::command]
#[specta::specta]
pub async fn git_commit_show(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    commit: String,
) -> CmdResult<GitCommitDetail> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    show(&r, &root, &commit).await
}

// --- Comparing branches -------------------------------------------------------------------------

/// Most commits [`git_compare`] lists (GitHub shows 250 on a pull request).
const MAX_COMPARE_COMMITS: usize = 250;

/// A file that differs between where a branch left another and the branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCompareFile {
    /// Relative to the repository root, with `/` separators.
    pub path: String,
    /// Where a renamed or copied file came from.
    pub orig_path: Option<String>,
    pub change: GitChange,
    /// Lines added and removed; `None` for a binary file.
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
}

/// What `head` has that `base` does not, as a pull request of `head` into `base` shows it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCompare {
    pub base: String,
    pub head: String,
    /// Where `head` left `base`; `None` when they have no history in common.
    pub merge_base: Option<String>,
    /// The commits of `head` that `base` does not have, newest first.
    pub commits: Vec<GitCommit>,
    /// There are more than those.
    pub more_commits: bool,
    /// What `head` changes since `merge_base`.
    pub files: Vec<GitCompareFile>,
    pub truncated: bool,
}

/// The full hash of commit `rev` (checked by [`check_start_point`]), or `NotFound`.
async fn commit_of(r: &Runner, root: &str, rev: &str) -> CmdResult<String> {
    check_start_point(rev)?;
    let spec = format!("{rev}^{{commit}}");
    let out = r
        .git(
            &[],
            &["-C", root, "rev-parse", "--verify", "--quiet", &spec],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let oid = text(&out.stdout).trim().to_owned();
    if !out.ok() || !is_hex(&oid) {
        let name = rev
            .strip_prefix("refs/heads/")
            .or_else(|| rev.strip_prefix("refs/remotes/"))
            .unwrap_or(rev);
        return Err(CmdError::new(
            ErrorCode::NotFound,
            format!("{name} is not in this repository"),
        ));
    }
    Ok(oid)
}

/// The lines added and removed per path in `git diff --numstat -z -M` output (`None` for a
/// binary file).
fn parse_numstat(out: &[u8]) -> Vec<(String, Option<u32>, Option<u32>)> {
    let mut fields = out.split(|&b| b == 0);
    let mut stats = Vec::new();
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        let mut parts = field.splitn(3, |&b| b == b'\t');
        let (Some(add), Some(del), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            break;
        };
        let count = |n: &[u8]| text(n).parse::<u32>().ok();
        // A rename or copy: the path is empty, then the old and the new path follow.
        let path = if path.is_empty() {
            let _from = fields.next();
            match fields.next() {
                Some(to) => text(to),
                None => break,
            }
        } else {
            text(path)
        };
        stats.push((path, count(add), count(del)));
    }
    stats
}

/// What `head` has that `base` does not (both `HEAD`, a full hash or a full branch name), in the
/// repository at `root`: the commits, and the files changed since the two parted.
pub(crate) async fn compare(
    r: &Runner,
    root: &str,
    base: &str,
    head: &str,
) -> CmdResult<GitCompare> {
    let base = commit_of(r, root, base).await?;
    let head = commit_of(r, root, head).await?;
    let found = r
        .git(
            &[],
            &["-C", root, "merge-base", &base, &head],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let merge_base =
        Some(text(&found.stdout).trim().to_owned()).filter(|m| found.ok() && is_hex(m));

    let range = format!("{base}..{head}");
    let count = format!("--max-count={}", MAX_COMPARE_COMMITS + 1);
    let args = [
        "-C",
        root,
        "log",
        "-z",
        "--no-show-signature",
        "--no-color",
        "--topo-order",
        "--decorate=full",
        "--decorate-refs=refs/heads/",
        "--decorate-refs=refs/remotes/",
        "--decorate-refs=refs/tags/",
        LOG_FORMAT,
        &count,
        &range,
        "--",
    ];
    let out = r.git(&[], &args, MAX_HISTORY_OUTPUT).await?;
    if !out.ok() && !out.cut {
        return Err(git_error("log", &out));
    }
    let mut commits = parse_log(&text(&out.stdout));
    if out.cut {
        commits.pop();
    }
    let more_commits = out.cut || commits.len() > MAX_COMPARE_COMMITS;
    commits.truncate(MAX_COMPARE_COMMITS);

    let Some(since) = merge_base.clone() else {
        return Ok(GitCompare {
            base,
            head,
            merge_base,
            commits,
            more_commits,
            files: Vec::new(),
            truncated: false,
        });
    };
    let diff = |what: &'static str| {
        let (since, head) = (since.clone(), head.clone());
        async move {
            let args = [
                "-C",
                root,
                "diff",
                "-z",
                what,
                "-M",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                &since,
                &head,
                "--",
            ];
            r.git(&[], &args, MAX_STATUS_OUTPUT).await
        }
    };
    let (names, stats) = tokio::join!(diff("--name-status"), diff("--numstat"));
    let (names, stats) = (names?, stats?);
    if !names.ok() && !names.cut {
        return Err(git_error("diff", &names));
    }
    let mut changes = parse_changes(&names.stdout);
    if names.cut {
        changes.pop();
    }
    let mut counts: std::collections::HashMap<String, (Option<u32>, Option<u32>)> =
        if stats.ok() && !stats.cut {
            parse_numstat(&stats.stdout)
                .into_iter()
                .map(|(path, add, del)| (path, (add, del)))
                .collect()
        } else {
            std::collections::HashMap::new()
        };
    let truncated = names.cut || changes.len() > MAX_FILES;
    changes.truncate(MAX_FILES);
    let files = changes
        .into_iter()
        .map(|f| {
            let (additions, deletions) = counts.remove(&f.path).unwrap_or((None, None));
            GitCompareFile {
                path: f.path,
                orig_path: f.orig_path,
                change: f.change,
                additions,
                deletions,
            }
        })
        .collect();
    Ok(GitCompare {
        base,
        head,
        merge_base,
        commits,
        more_commits,
        files,
        truncated,
    })
}

/// What `head` has that `base` does not in the repository at `root` (see [`compare`]).
#[tauri::command]
#[specta::specta]
pub async fn git_compare(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    base: String,
    head: String,
) -> CmdResult<GitCompare> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    compare(&r, &root, &base, &head).await
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::tests::setup;
    use super::*;

    #[test]
    fn parses_refs_and_commits() {
        assert_eq!(
            parse_refs(
                "HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main, \
                 refs/remotes/origin/HEAD, refs/heads/side"
            ),
            vec![
                GitRef {
                    name: "main".into(),
                    kind: GitRefKind::Branch,
                    current: true
                },
                GitRef {
                    name: "v1".into(),
                    kind: GitRefKind::Tag,
                    current: false
                },
                GitRef {
                    name: "origin/main".into(),
                    kind: GitRefKind::Remote,
                    current: false
                },
                GitRef {
                    name: "side".into(),
                    kind: GitRefKind::Branch,
                    current: false
                },
            ]
        );
        assert_eq!(parse_refs("HEAD")[0].kind, GitRefKind::Head);
        assert!(parse_refs("").is_empty());

        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let c = "c".repeat(40);
        let out = format!(
            "{a}\u{1f}{b} {c}\u{1f}Ada\u{1f}ada@x\u{1f}17\u{1f}HEAD -> refs/heads/main\u{1f}Merge x\0\
             \n{b}\u{1f}\u{1f}Grace\u{1f}g@x\u{1f}16\u{1f}\u{1f}First: it\u{1f}s\0"
        );
        let log = parse_log(&out);
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].parents, vec![b.clone(), c]);
        assert_eq!(log[0].refs.len(), 1);
        assert_eq!(log[1].parents, Vec::<String>::new());
        assert_eq!(log[1].subject, "First: it");

        assert_eq!(
            parse_changes(b"M\0a.txt\0R087\0old.txt\0new.txt\0A\0b.txt\0"),
            vec![
                GitCommitFile {
                    path: "a.txt".into(),
                    orig_path: None,
                    change: GitChange::Modified
                },
                GitCommitFile {
                    path: "new.txt".into(),
                    orig_path: Some("old.txt".into()),
                    change: GitChange::Renamed
                },
                GitCommitFile {
                    path: "b.txt".into(),
                    orig_path: None,
                    change: GitChange::Added
                },
            ]
        );
    }

    #[tokio::test]
    async fn reads_the_history_of_a_real_repository() {
        let Some(git) = find_git() else {
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let d = tmp.path();
        let dir = d.to_string_lossy().into_owned();
        let r = Runner::Local(git.clone());
        setup(&git, d, &["init", "-q", "-b", "main"]);
        // No commits yet: no history.
        let empty = log(&r, &dir, false, 0, 50).await.expect("empty");
        assert!(empty.commits.is_empty() && !empty.more);
        let empty = log(&r, &dir, true, 0, 50).await.expect("empty, all");
        assert!(empty.commits.is_empty());

        std::fs::write(d.join("f.txt"), "one\n").expect("write");
        std::fs::write(d.join("old.txt"), "a\nb\nc\nd\ne\n").expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "first\n\nwith a body"]);
        setup(&git, d, &["switch", "-q", "-c", "side"]);
        std::fs::write(d.join("side.txt"), "s\n").expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "on side"]);
        setup(&git, d, &["switch", "-q", "main"]);
        setup(&git, d, &["mv", "old.txt", "new.txt"]);
        std::fs::write(d.join("f.txt"), "two\n").expect("write");
        setup(&git, d, &["commit", "-q", "-am", "rename and change"]);
        setup(&git, d, &["tag", "v1"]);
        setup(
            &git,
            d,
            &["merge", "-q", "--no-ff", "-m", "merge side", "side"],
        );

        let main = log(&r, &dir, false, 0, 50).await.expect("log");
        let subjects: Vec<&str> = main.commits.iter().map(|c| c.subject.as_str()).collect();
        assert_eq!(subjects.first(), Some(&"merge side"));
        assert_eq!(subjects.last(), Some(&"first"));
        assert_eq!(main.commits.len(), 4);
        let merge = &main.commits[0];
        assert_eq!(merge.parents.len(), 2);
        assert!(merge.refs.iter().any(|x| x.name == "main" && x.current));
        let tagged = main
            .commits
            .iter()
            .find(|c| c.subject == "rename and change")
            .expect("tagged");
        assert!(
            tagged
                .refs
                .iter()
                .any(|x| x.name == "v1" && x.kind == GitRefKind::Tag)
        );

        // Paging.
        let page = log(&r, &dir, false, 1, 2).await.expect("page");
        assert_eq!(page.commits.len(), 2);
        assert!(page.more);
        assert_eq!(page.commits[0].commit, main.commits[1].commit);
        let last = log(&r, &dir, false, 3, 2).await.expect("last");
        assert_eq!(last.commits.len(), 1);
        assert!(!last.more);

        // Every branch: a commit only `other` has shows too.
        setup(&git, d, &["branch", "other", "HEAD~1"]);
        setup(&git, d, &["switch", "-q", "other"]);
        std::fs::write(d.join("o.txt"), "o\n").expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "on other"]);
        setup(&git, d, &["switch", "-q", "main"]);
        let mine = log(&r, &dir, false, 0, 50).await.expect("mine");
        assert!(!mine.commits.iter().any(|c| c.subject == "on other"));
        let all = log(&r, &dir, true, 0, 50).await.expect("all");
        assert!(all.commits.iter().any(|c| c.subject == "on other"));

        // One commit: its whole message and files, a rename with where it came from.
        let detail = show(&r, &dir, &tagged.commit).await.expect("show");
        assert_eq!(detail.message, "rename and change");
        assert_eq!(detail.committer, None);
        let mut files = detail.files.clone();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(
            files,
            vec![
                GitCommitFile {
                    path: "f.txt".into(),
                    orig_path: None,
                    change: GitChange::Modified
                },
                GitCommitFile {
                    path: "new.txt".into(),
                    orig_path: Some("old.txt".into()),
                    change: GitChange::Renamed
                },
            ]
        );
        let first = main.commits.last().expect("first");
        let detail = show(&r, &dir, &first.commit).await.expect("root");
        assert_eq!(detail.message, "first\n\nwith a body");
        assert_eq!(detail.files.len(), 2);
        assert!(detail.parents.is_empty());
        // A merge: against its first parent.
        let detail = show(&r, &dir, &merge.commit).await.expect("merge");
        assert_eq!(
            detail
                .files
                .iter()
                .map(|f| f.path.as_str())
                .collect::<Vec<_>>(),
            vec!["side.txt"]
        );
        assert!(show(&r, &dir, "--all").await.is_err());
        assert!(show(&r, &dir, &"0".repeat(40)).await.is_err());
    }

    #[test]
    fn parses_line_counts() {
        let out = b"3\t1\ta.txt\x00-\t-\tlogo.png\x000\t0\t\x00old.txt\x00new.txt\x00";
        assert_eq!(
            parse_numstat(out),
            vec![
                ("a.txt".to_owned(), Some(3), Some(1)),
                ("logo.png".to_owned(), None, None),
                ("new.txt".to_owned(), Some(0), Some(0)),
            ]
        );
    }

    #[tokio::test]
    async fn compares_branches() {
        let Some(git) = find_git() else {
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let d = tmp.path();
        let dir = d.to_string_lossy().into_owned();
        let r = Runner::Local(git.clone());
        setup(&git, d, &["init", "-q", "-b", "main"]);
        std::fs::write(d.join("a.txt"), "one\n").expect("write");
        std::fs::write(d.join("old.txt"), "a\nb\nc\nd\ne\n").expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "first"]);
        setup(&git, d, &["switch", "-q", "-c", "feature"]);
        std::fs::write(d.join("a.txt"), "one\ntwo\nthree\n").expect("write");
        std::fs::write(d.join("logo.png"), [0u8, 1, 2, 0]).expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "grow"]);
        setup(&git, d, &["mv", "old.txt", "new.txt"]);
        setup(&git, d, &["commit", "-q", "-m", "rename"]);
        // The base moves on: not part of what the branch changes.
        setup(&git, d, &["switch", "-q", "main"]);
        std::fs::write(d.join("main.txt"), "m\n").expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "on main"]);

        let c = compare(&r, &dir, "refs/heads/main", "refs/heads/feature")
            .await
            .expect("compare");
        let subjects: Vec<&str> = c.commits.iter().map(|c| c.subject.as_str()).collect();
        assert_eq!(subjects, vec!["rename", "grow"]);
        assert!(!c.more_commits && !c.truncated);
        assert!(c.merge_base.is_some());
        let files: Vec<_> = c
            .files
            .iter()
            .map(|f| (f.path.as_str(), f.change, f.additions, f.deletions))
            .collect();
        assert_eq!(
            files,
            vec![
                ("a.txt", GitChange::Modified, Some(2), Some(0)),
                ("logo.png", GitChange::Added, None, None),
                ("new.txt", GitChange::Renamed, Some(0), Some(0)),
            ]
        );
        assert_eq!(c.files[2].orig_path.as_deref(), Some("old.txt"));

        // Nothing new the other way round but the base's own commit, and nothing to the same.
        let back = compare(&r, &dir, "refs/heads/feature", "HEAD")
            .await
            .expect("back");
        assert_eq!(back.commits.len(), 1);
        let same = compare(&r, &dir, "HEAD", "refs/heads/main")
            .await
            .expect("same");
        assert!(same.commits.is_empty() && same.files.is_empty());

        // Histories with nothing in common.
        setup(&git, d, &["switch", "-q", "--orphan", "other"]);
        std::fs::write(d.join("o.txt"), "o\n").expect("write");
        setup(&git, d, &["add", "o.txt"]);
        setup(&git, d, &["commit", "-q", "-m", "other"]);
        let apart = compare(&r, &dir, "refs/heads/main", "HEAD")
            .await
            .expect("apart");
        assert!(apart.merge_base.is_none() && apart.files.is_empty());
        assert_eq!(apart.commits.len(), 1);

        // Missing branches and anything that is not a branch, a hash or HEAD.
        let missing = compare(&r, &dir, "refs/heads/nope", "HEAD").await;
        assert_eq!(
            missing.map(|_| ()).map_err(|e| e.code),
            Err(ErrorCode::NotFound)
        );
        assert!(compare(&r, &dir, "--all", "HEAD").await.is_err());
        assert!(compare(&r, &dir, "main~1", "HEAD").await.is_err());
    }
}
