// SPDX-License-Identifier: GPL-3.0-or-later
//! The stash: listing the stashed changes of a repository ([`git_stashes`]), what one holds
//! ([`git_stash_show`]), and applying, popping and dropping them ([`git_stash_apply`],
//! [`git_stash_drop`], [`git_stash_clear`]). Stashing is [`super::git_stash_push`].
//!
//! A stash is named by its position (`stash@{2}`) and its commit: the commands check that the
//! position still holds that commit, so a stash made or dropped in a terminal meanwhile never
//! makes them act on another one. Applying keeps the rules of the module: outside trusted
//! folders no filters run (a stash that would write files using a filter driver is refused) and
//! merge drivers named by the repository are refused.

use serde::Serialize;
use specta::Type;

use super::remote::{conflicted, refuse_merge_drivers};
use super::{
    CmdError, CmdResult, ErrorCode, FsSource, GitChange, MAX_FILES, MAX_HISTORY_OUTPUT,
    MAX_SMALL_OUTPUT, MAX_STATUS_OUTPUT, Runner, change, check_path, git_error, is_hex,
    need_runner, nul_paths, refuse_filtered, repo_config, text, write_overrides,
};

/// Most stashes listed.
const MAX_STASHES: usize = 500;

/// A stash of a repository, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStash {
    /// Its position: `stash@{index}`.
    pub index: u32,
    /// Its commit (full hash): what the commands check the position against.
    pub commit: String,
    /// When it was made (seconds since 1970).
    pub time: u32,
    /// The branch it was made on (`None`: a detached `HEAD`).
    pub branch: Option<String>,
    /// Its message: the one given, or git's (“1a2b3c4 the last commit's subject”).
    pub message: String,
    /// Git made the message (`git stash` without one).
    pub wip: bool,
}

/// The stashes of a repository.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStashes {
    pub stashes: Vec<GitStash>,
    /// There were more than [`MAX_STASHES`].
    pub truncated: bool,
}

/// A file a stash changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStashFile {
    /// Relative to the repository root, with `/` separators.
    pub path: String,
    pub change: GitChange,
    /// An untracked file the stash took along (its text is in [`GitStashDetail::untracked`]).
    pub untracked: bool,
}

/// What a stash holds: its files, and the commits their texts are in.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStashDetail {
    /// The commit the changes were made on (the left side of a comparison).
    pub base: String,
    /// The commit with the untracked files, if it took any.
    pub untracked: Option<String>,
    pub files: Vec<GitStashFile>,
    pub truncated: bool,
}

/// How applying a stash ended.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStashApplied {
    /// Files with conflicts: resolve them and stage them. A popped stash is then kept.
    pub conflicts: Vec<String>,
    /// The stash was dropped (popped without conflicts).
    pub dropped: bool,
}

/// Field separator of [`list`]'s format.
const SEP: char = '\u{1f}';

/// One stash of `git log -g --format=%H%x1f%ct%x1f%gs -z refs/stash` (`index`: its position).
fn parse_stash(index: u32, entry: &str) -> Option<GitStash> {
    let mut f = entry.splitn(3, SEP);
    let commit = f.next()?.trim().to_owned();
    let time = f.next()?.trim().parse().ok()?;
    let subject = f.next()?.trim_end_matches('\n');
    // “WIP on main: 1a2b3c4 subject” (git's message) or “On main: message”.
    let (wip, rest) = match subject.strip_prefix("WIP on ") {
        Some(rest) => (true, rest),
        None => (false, subject.strip_prefix("On ").unwrap_or(subject)),
    };
    let (branch, message) = match rest.split_once(": ") {
        Some((b, m)) => (Some(b), m),
        None => (None, rest),
    };
    let branch = branch.filter(|b| *b != "(no branch)").map(str::to_owned);
    is_hex(&commit).then(|| GitStash {
        index,
        commit,
        time,
        branch,
        message: message.to_owned(),
        wip,
    })
}

/// The stashes of the repository at `root`, newest first.
pub(crate) async fn list(r: &Runner, root: &str) -> CmdResult<GitStashes> {
    let has = r
        .git(
            &[],
            &["-C", root, "rev-parse", "--verify", "--quiet", "refs/stash"],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !has.ok() {
        return Ok(GitStashes {
            stashes: Vec::new(),
            truncated: false,
        });
    }
    let count = format!("--max-count={}", MAX_STASHES + 1);
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "log",
                "--walk-reflogs",
                "--no-show-signature",
                "-z",
                &count,
                "--format=%H%x1f%ct%x1f%gs",
                "refs/stash",
                "--",
            ],
            MAX_HISTORY_OUTPUT,
        )
        .await?;
    if !out.ok() && !out.cut {
        return Err(git_error("log", &out));
    }
    let raw = text(&out.stdout);
    let mut stashes: Vec<GitStash> = raw
        .split('\0')
        .filter(|e| !e.trim().is_empty())
        .zip(0u32..)
        .filter_map(|(e, i)| parse_stash(i, e))
        .collect();
    let truncated = out.cut || stashes.len() > MAX_STASHES;
    if out.cut {
        // The last entry may be cut off.
        stashes.pop();
    }
    stashes.truncate(MAX_STASHES);
    Ok(GitStashes { stashes, truncated })
}

/// The full hash of `rev` in the repository at `root`, if it names a commit.
async fn commit_of(r: &Runner, root: &str, rev: &str) -> CmdResult<Option<String>> {
    let spec = format!("{rev}^{{commit}}");
    let out = r
        .git(
            &[],
            &["-C", root, "rev-parse", "--verify", "--quiet", &spec],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    Ok(out
        .ok()
        .then(|| text(&out.stdout).trim().to_owned())
        .filter(|h| is_hex(h)))
}

/// `stash@{index}`, once it is checked to still be stash `commit`.
async fn stash_ref(r: &Runner, root: &str, index: u32, commit: &str) -> CmdResult<String> {
    check_commit(commit)?;
    let name = format!("stash@{{{index}}}");
    let full = format!("refs/{name}");
    match commit_of(r, root, &full).await? {
        Some(h) if h.starts_with(commit) || commit.starts_with(&h) => Ok(name),
        _ => Err(CmdError::new(
            ErrorCode::Conflict,
            "the stashes changed meanwhile: look at the list again",
        )),
    }
}

fn check_commit(commit: &str) -> CmdResult<()> {
    if !(7..=64).contains(&commit.len()) || !is_hex(commit) {
        return Err(CmdError::invalid("invalid commit"));
    }
    Ok(())
}

/// The parents of stash `commit` (its base, its index and, if it took untracked files, their
/// commit); an error when it is not a stash.
async fn parents(r: &Runner, root: &str, commit: &str) -> CmdResult<Vec<String>> {
    check_commit(commit)?;
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "rev-list",
                "--no-walk",
                "--parents",
                commit,
                "--",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("rev-list", &out));
    }
    let all: Vec<String> = text(&out.stdout)
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    if all.len() < 3 {
        return Err(CmdError::invalid("not a stash"));
    }
    Ok(all[1..].to_vec())
}

/// The changes of `base..commit` as `(path, change)`, `--name-status -z` without renames.
fn parse_name_status(out: &[u8]) -> Vec<(String, GitChange)> {
    let mut fields = out.split(|&b| b == 0);
    let mut files = Vec::new();
    while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
        let Some(c) = status.first().copied().and_then(change) else {
            continue;
        };
        if !path.is_empty() {
            files.push((text(path), c));
        }
    }
    files
}

/// The files stash `commit` of the repository at `root` changes, and where their texts are.
pub(crate) async fn show(r: &Runner, root: &str, commit: &str) -> CmdResult<GitStashDetail> {
    let parents = parents(r, root, commit).await?;
    let base = parents[0].clone();
    let untracked = parents.get(2).cloned();
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "diff-tree",
                "-r",
                "-z",
                "--name-status",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                &base,
                commit,
                "--",
            ],
            MAX_STATUS_OUTPUT,
        )
        .await?;
    if !out.ok() && !out.cut {
        return Err(git_error("diff-tree", &out));
    }
    let mut truncated = out.cut;
    let mut files: Vec<GitStashFile> = parse_name_status(&out.stdout)
        .into_iter()
        .map(|(path, change)| GitStashFile {
            path,
            change,
            untracked: false,
        })
        .collect();
    if let Some(u) = &untracked {
        let out = r
            .git(
                &[],
                &["-C", root, "ls-tree", "-r", "-z", "--name-only", u, "--"],
                MAX_STATUS_OUTPUT,
            )
            .await?;
        if !out.ok() && !out.cut {
            return Err(git_error("ls-tree", &out));
        }
        truncated |= out.cut;
        files.extend(nul_paths(&out.stdout).map(|path| GitStashFile {
            path,
            change: GitChange::Untracked,
            untracked: true,
        }));
    }
    truncated |= files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    Ok(GitStashDetail {
        base,
        untracked,
        files,
        truncated,
    })
}

/// Refuses to apply a stash that runs what the repository sets up outside trusted folders: one
/// that would write files using a filter driver, or merge with the repository's merge drivers.
/// The `-c` options to apply it with.
async fn apply_overrides(r: &Runner, root: &str, commit: &str) -> CmdResult<Vec<String>> {
    let cfg = repo_config(r, root).await?;
    if !r.trusted() {
        refuse_merge_drivers(r, root).await?;
        if !cfg.filters.is_empty() {
            let detail = show(r, root, commit).await?;
            let paths: Vec<String> = detail.files.into_iter().map(|f| f.path).collect();
            if paths
                .iter()
                .any(|p| p == ".gitattributes" || p.ends_with("/.gitattributes"))
            {
                return Err(CmdError::new(
                    ErrorCode::Unsupported,
                    "the stash changes git attributes and the repository uses git filters \
                     (such as Git LFS), which Termwire does not run: use a terminal",
                ));
            }
            refuse_filtered(r, root, &cfg.filters, &paths).await?;
        }
    }
    Ok(write_overrides(cfg))
}

/// Whether git refused to apply a stash because of local changes or files in the way.
fn blocked(said: &str) -> bool {
    super::remote::blocked_by_changes(said)
        || said.contains("already exists, no checkout")
        || said.contains("could not restore untracked files")
        || said.contains("Cannot apply a stash in the middle of a merge")
}

/// Applies stash `index` (checked to be `commit`) to the repository at `root`, and with `pop`
/// drops it when it applied without conflicts (as `git stash pop`).
pub(crate) async fn apply(
    r: &Runner,
    root: &str,
    index: u32,
    commit: &str,
    pop: bool,
) -> CmdResult<GitStashApplied> {
    let name = stash_ref(r, root, index, commit).await?;
    let extra = apply_overrides(r, root, commit).await?;
    let cmd = if pop { "pop" } else { "apply" };
    let out = r
        .run_without_paths(
            &extra,
            &["-C", root, "stash", cmd, "-q", &name],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let conflicts = conflicted(r, root).await?;
    if out.ok() {
        return Ok(GitStashApplied {
            conflicts,
            dropped: pop,
        });
    }
    if !conflicts.is_empty() {
        // Applied with conflicts: git keeps the stash, also when popping.
        return Ok(GitStashApplied {
            conflicts,
            dropped: false,
        });
    }
    let said = format!("{}\n{}", text(&out.stdout), text(&out.stderr));
    if blocked(&said) {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            "your local changes are in the way of the stash: commit or stash them first",
        ));
    }
    Err(super::git_error_lines("stash", &out, 12))
}

/// Drops stash `index` (checked to be `commit`) of the repository at `root`.
pub(crate) async fn drop_stash(r: &Runner, root: &str, index: u32, commit: &str) -> CmdResult<()> {
    let name = stash_ref(r, root, index, commit).await?;
    let out = r
        .git(
            &write_overrides(repo_config(r, root).await?),
            &["-C", root, "stash", "drop", "-q", &name],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("stash", &out));
    }
    Ok(())
}

/// Drops every stash of the repository at `root`, once it is checked that the newest is still
/// `newest` (the list the user saw).
pub(crate) async fn clear(r: &Runner, root: &str, newest: &str) -> CmdResult<()> {
    stash_ref(r, root, 0, newest).await?;
    let out = r
        .git(&[], &["-C", root, "stash", "clear"], MAX_SMALL_OUTPUT)
        .await?;
    if !out.ok() {
        return Err(git_error("stash", &out));
    }
    Ok(())
}

/// The stashes of the repository at `root`, newest first.
#[tauri::command]
#[specta::specta]
pub async fn git_stashes(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
) -> CmdResult<GitStashes> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    list(&r, &root).await
}

/// The files stash `commit` of the repository at `root` changes, and the commits their texts
/// are in (to compare with [`super::git_original_at`]).
#[tauri::command]
#[specta::specta]
pub async fn git_stash_show(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    commit: String,
) -> CmdResult<GitStashDetail> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    show(&r, &root, &commit).await
}

/// Applies stash `index` (which must still be `commit`) to the repository at `root`; with
/// `pop`, drops it afterwards unless it had conflicts. Local changes in the way fail with code
/// `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn git_stash_apply(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    index: u32,
    commit: String,
    pop: bool,
) -> CmdResult<GitStashApplied> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    apply(&r, &root, index, &commit, pop).await
}

/// Drops stash `index` (which must still be `commit`) of the repository at `root`.
#[tauri::command]
#[specta::specta]
pub async fn git_stash_drop(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    index: u32,
    commit: String,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    drop_stash(&r, &root, index, &commit).await
}

/// Drops every stash of the repository at `root` (whose newest must still be `newest`).
#[tauri::command]
#[specta::specta]
pub async fn git_stash_clear(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    newest: String,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    clear(&r, &root, &newest).await
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::stash_push;
    use super::super::tests::setup;
    use super::*;
    use std::path::Path;

    #[test]
    fn parses_stash_entries() {
        let h = "a".repeat(40);
        let s = parse_stash(
            2,
            &format!("{h}\u{1f}1700000000\u{1f}On main: before lunch"),
        )
        .expect("stash");
        assert_eq!(
            s,
            GitStash {
                index: 2,
                commit: h.clone(),
                time: 1_700_000_000,
                branch: Some("main".into()),
                message: "before lunch".into(),
                wip: false,
            }
        );
        let s = parse_stash(
            0,
            &format!("{h}\u{1f}1\u{1f}WIP on feature/x: 1a2b3c4 Fix: the parser\n"),
        )
        .expect("wip");
        assert_eq!(s.branch.as_deref(), Some("feature/x"));
        assert_eq!(s.message, "1a2b3c4 Fix: the parser");
        assert!(s.wip);
        let s = parse_stash(0, &format!("{h}\u{1f}1\u{1f}WIP on (no branch): abc x")).expect("d");
        assert_eq!(s.branch, None);
        assert!(parse_stash(0, "nothex\u{1f}1\u{1f}On main: x").is_none());
        assert_eq!(
            parse_name_status(b"M\0a.txt\0D\0b/c.txt\0A\0n.txt\0"),
            vec![
                ("a.txt".into(), GitChange::Modified),
                ("b/c.txt".into(), GitChange::Deleted),
                ("n.txt".into(), GitChange::Added),
            ]
        );
    }

    fn repo(git: &Path) -> (tempfile::TempDir, String) {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path();
        setup(git, dir, &["init", "-q", "-b", "main"]);
        setup(git, dir, &["config", "user.name", "t"]);
        setup(git, dir, &["config", "user.email", "t@example.com"]);
        setup(git, dir, &["config", "commit.gpgsign", "false"]);
        // Line endings as written: Windows' git converts to CRLF on checkout (`core.autocrlf`).
        setup(git, dir, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.join("f.txt"), "one\ntwo\nthree\n").expect("write");
        setup(git, dir, &["add", "."]);
        setup(git, dir, &["commit", "-q", "-m", "first"]);
        let path = dir.to_string_lossy().into_owned();
        (tmp, path)
    }

    #[tokio::test]
    async fn lists_shows_applies_and_drops_stashes() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let d = Path::new(&dir);
        let r = Runner::Local(git.clone());
        assert!(list(&r, &dir).await.expect("none").stashes.is_empty());

        // Two stashes: one with an untracked file, one with git's message.
        std::fs::write(d.join("f.txt"), "ONE\ntwo\nthree\n").expect("write");
        std::fs::write(d.join("new.txt"), "new\n").expect("write");
        stash_push(&r, &dir, "first try", true)
            .await
            .expect("stash")
            .expect("stashed");
        std::fs::write(d.join("f.txt"), "one\ntwo\nTHREE\n").expect("write");
        setup(&git, d, &["stash", "push", "-q"]);
        let all = list(&r, &dir).await.expect("list").stashes;
        assert_eq!(all.len(), 2);
        assert!(all[0].wip && all[0].message.ends_with("first"));
        assert_eq!(all[1].message, "first try");
        assert_eq!(all[1].branch.as_deref(), Some("main"));
        assert_eq!(all[1].index, 1);

        let detail = show(&r, &dir, &all[1].commit).await.expect("show");
        assert_eq!(
            detail.files,
            vec![
                GitStashFile {
                    path: "f.txt".into(),
                    change: GitChange::Modified,
                    untracked: false,
                },
                GitStashFile {
                    path: "new.txt".into(),
                    change: GitChange::Untracked,
                    untracked: true,
                },
            ]
        );
        let untracked = detail.untracked.expect("untracked commit");
        assert_eq!(
            super::super::original_at(&r, &dir, &untracked, "new.txt")
                .await
                .expect("text")
                .as_deref(),
            Some("new\n")
        );
        assert_eq!(
            super::super::original_at(&r, &dir, &detail.base, "f.txt")
                .await
                .expect("text")
                .as_deref(),
            Some("one\ntwo\nthree\n")
        );
        assert!(show(&r, &dir, &detail.base).await.is_err(), "not a stash");

        // A position that no longer holds the commit is refused.
        let e = apply(&r, &dir, 0, &all[1].commit, false)
            .await
            .expect_err("moved");
        assert_eq!(e.code, ErrorCode::Conflict);

        // Pop the older one: its files come back, and it is gone.
        let res = apply(&r, &dir, 1, &all[1].commit, true).await.expect("pop");
        assert!(res.dropped && res.conflicts.is_empty());
        assert_eq!(
            std::fs::read_to_string(d.join("f.txt")).expect("read"),
            "ONE\ntwo\nthree\n"
        );
        assert_eq!(
            std::fs::read_to_string(d.join("new.txt")).expect("read"),
            "new\n"
        );
        let left = list(&r, &dir).await.expect("list").stashes;
        assert_eq!(left.len(), 1);

        // The other one changes the same file: local changes are in the way.
        let e = apply(&r, &dir, 0, &left[0].commit, false)
            .await
            .expect_err("in the way");
        assert_eq!(e.code, ErrorCode::Conflict);

        // A commit that changes the same line: it applies with a conflict and is kept.
        std::fs::write(d.join("f.txt"), "one\ntwo\nthree!\n").expect("write");
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "loud"]);
        let res = apply(&r, &dir, 0, &left[0].commit, true)
            .await
            .expect("conflict");
        assert_eq!(res.conflicts, vec!["f.txt".to_owned()]);
        assert!(!res.dropped);
        assert_eq!(list(&r, &dir).await.expect("list").stashes.len(), 1);
        setup(&git, d, &["checkout", "-q", "HEAD", "--", "f.txt"]);

        drop_stash(&r, &dir, 0, &left[0].commit)
            .await
            .expect("drop");
        assert!(list(&r, &dir).await.expect("list").stashes.is_empty());

        // Clearing checks the newest first.
        std::fs::write(d.join("f.txt"), "x\n").expect("write");
        setup(&git, d, &["stash", "push", "-q"]);
        let e = clear(&r, &dir, &"0".repeat(40)).await.expect_err("other");
        assert_eq!(e.code, ErrorCode::Conflict);
        let newest = list(&r, &dir).await.expect("list").stashes[0]
            .commit
            .clone();
        clear(&r, &dir, &newest).await.expect("clear");
        assert!(list(&r, &dir).await.expect("list").stashes.is_empty());
    }

    #[tokio::test]
    async fn applies_filtered_files_only_in_trusted_folders() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let d = Path::new(&dir);
        std::fs::write(d.join(".gitattributes"), "*.bin filter=mark\n").expect("write");
        std::fs::write(d.join("a.bin"), "data\n").expect("write");
        setup(&git, d, &["config", "filter.mark.clean", "cat"]);
        setup(&git, d, &["config", "filter.mark.smudge", "cat"]);
        setup(&git, d, &["add", "."]);
        setup(&git, d, &["commit", "-q", "-m", "bin"]);
        std::fs::write(d.join("a.bin"), "more data\n").expect("write");
        std::fs::write(d.join("f.txt"), "changed\n").expect("write");
        setup(&git, d, &["stash", "push", "-q"]);
        let stash = list(&Runner::Local(git.clone()), &dir)
            .await
            .expect("list")
            .stashes[0]
            .commit
            .clone();

        let e = apply(&Runner::Local(git.clone()), &dir, 0, &stash, false)
            .await
            .expect_err("filtered");
        assert_eq!(e.code, ErrorCode::Unsupported);
        assert!(e.message.contains("a.bin"), "{}", e.message);
        assert_eq!(
            std::fs::read_to_string(d.join("f.txt")).expect("read"),
            "one\ntwo\nthree\n"
        );

        let res = apply(&Runner::Trusted(git.clone()), &dir, 0, &stash, false)
            .await
            .expect("trusted");
        assert!(res.conflicts.is_empty());
        assert_eq!(
            std::fs::read_to_string(d.join("a.bin")).expect("read"),
            "more data\n"
        );
    }
}
