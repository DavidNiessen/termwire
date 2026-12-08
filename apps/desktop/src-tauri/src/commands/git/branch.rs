// SPDX-License-Identifier: GPL-3.0-or-later
//! Working with branches: merging one into the current branch, rebasing the current branch
//! onto one, the merge or rebase in progress (and cherry-picks and reverts started in a
//! terminal) with continue, skip and abort, and renaming and deleting branches.
//!
//! These keep the rules of the module: outside trusted folders no hooks or filters run, merge
//! drivers named by the repository are refused, and a merge or rebase that would write files
//! using a filter driver is refused (as switching branches is). Commits they make are signed as
//! the user's configuration says, with the signing programs from the user's own configuration
//! there. Git never opens an editor: merge commits get git's message (`--no-edit`) and
//! continuing keeps the message git proposes (`core.editor=:`).

use serde::{Deserialize, Serialize};
use specta::Type;

use super::remote::{
    blocked_by_changes, conflicted, current_branch, no_branch, refuse_merge_drivers, rev,
};
use super::{
    CmdError, CmdResult, ErrorCode, FsSource, MAX_SMALL_OUTPUT, Runner, check_branch_name,
    check_path, check_start_point, commit_error, commit_overrides, git_error, need_runner,
    refuse_filtered_checkout, repo_config, text,
};

/// Most bytes of git's state files read (a merge message).
const MAX_STATE_FILE: usize = 16 * 1024;

/// What is in progress in a repository: a merge, rebase, cherry-pick or revert that stopped
/// (on conflicts, or to edit).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitOperationKind {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

/// The operation in progress in a repository ([`super::GitStatus::operation`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitOperation {
    pub kind: GitOperationKind,
    /// The message git proposes for the commit it makes when continuing (a merge's
    /// “Merge branch 'x'”, with the conflicts listed), if any.
    pub message: Option<String>,
    /// A rebase: the commit it is at (from 1) and how many it applies.
    pub step: Option<u32>,
    pub total: Option<u32>,
    /// A rebase: the branch being rebased (`None`: a detached `HEAD`).
    pub branch: Option<String>,
}

/// The files of git's folder that say what is in progress, in the order
/// [`operation_from`] reads them.
pub(crate) const STATE_FILES: &[&str] = &[
    "MERGE_HEAD",
    "MERGE_MSG",
    "rebase-merge",
    "rebase-merge/msgnum",
    "rebase-merge/end",
    "rebase-merge/head-name",
    "rebase-apply",
    "rebase-apply/next",
    "rebase-apply/last",
    "rebase-apply/head-name",
    "rebase-apply/applying",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
];

/// A merge message without git's comment lines (`# Conflicts:` and the files listed under it
/// stay: git keeps them as the message says).
fn message_of(raw: &str) -> Option<String> {
    let kept: Vec<&str> = raw
        .lines()
        .filter(|l| !l.starts_with('#') || l.starts_with("# Conflicts"))
        .collect();
    let msg = kept.join("\n").trim().to_owned();
    (!msg.is_empty()).then_some(msg)
}

/// What is in progress, from git's state files ([`STATE_FILES`], as
/// [`Runner::state_files`] reads them).
pub(crate) fn operation_from(files: &[Option<String>]) -> Option<GitOperation> {
    let get = |name: &str| {
        STATE_FILES
            .iter()
            .position(|n| *n == name)
            .and_then(|i| files.get(i).cloned().flatten())
    };
    let number = |name: &str| get(name).and_then(|v| v.trim().parse::<u32>().ok());
    let branch = |name: &str| {
        get(name).and_then(|v| {
            let v = v.trim();
            v.strip_prefix("refs/heads/").map(str::to_owned)
        })
    };
    let op = |kind| GitOperation {
        kind,
        message: get("MERGE_MSG").as_deref().and_then(message_of),
        step: None,
        total: None,
        branch: None,
    };
    if get("rebase-merge").is_some() {
        return Some(GitOperation {
            message: None,
            step: number("rebase-merge/msgnum"),
            total: number("rebase-merge/end"),
            branch: branch("rebase-merge/head-name"),
            ..op(GitOperationKind::Rebase)
        });
    }
    // `rebase-apply` is also `git am`'s, which is not offered here.
    if get("rebase-apply").is_some() && get("rebase-apply/applying").is_none() {
        return Some(GitOperation {
            message: None,
            step: number("rebase-apply/next"),
            total: number("rebase-apply/last"),
            branch: branch("rebase-apply/head-name"),
            ..op(GitOperationKind::Rebase)
        });
    }
    if get("MERGE_HEAD").is_some() {
        return Some(op(GitOperationKind::Merge));
    }
    if get("CHERRY_PICK_HEAD").is_some() {
        return Some(op(GitOperationKind::CherryPick));
    }
    if get("REVERT_HEAD").is_some() {
        return Some(op(GitOperationKind::Revert));
    }
    None
}

/// What is in progress in the repository whose git folder is `git_dir`.
pub(crate) async fn operation(r: &Runner, git_dir: &str) -> CmdResult<Option<GitOperation>> {
    let files = r.state_files(git_dir, STATE_FILES, MAX_STATE_FILE).await?;
    Ok(operation_from(&files))
}

/// The operation in progress in the repository at `root`.
async fn operation_at(r: &Runner, root: &str) -> CmdResult<Option<GitOperation>> {
    let out = r
        .git(
            &[],
            &["-C", root, "rev-parse", "--absolute-git-dir"],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !out.ok() {
        return Err(git_error("rev-parse", &out));
    }
    operation(r, text(&out.stdout).trim()).await
}

/// How a merge, rebase or continue ended.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeResult {
    /// `HEAD` moved (`false`: already up to date).
    pub updated: bool,
    /// Files with conflicts: it stopped there (see [`super::GitStatus::operation`]).
    pub conflicts: Vec<String>,
    /// It stopped without conflicts (a rebase step that stops to edit a commit).
    pub stopped: bool,
}

/// Checks the branch (or other revision) to merge or rebase onto: what the branch list gives
/// (`main`, `origin/main`), never an option.
fn check_target(target: &str) -> CmdResult<()> {
    check_start_point(target)
}

/// The name `target` (a full branch name) is merged by: its short name (`main`, `origin/main`:
/// what git's message names) when that names the same branch, else the full name (a tag or a
/// branch elsewhere has that short name).
async fn merge_name(r: &Runner, root: &str, target: &str) -> CmdResult<String> {
    let short = target
        .strip_prefix("refs/heads/")
        .or_else(|| target.strip_prefix("refs/remotes/"));
    let Some(short) = short else {
        return Ok(target.to_owned());
    };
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
                short,
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    Ok(if out.ok() && text(&out.stdout).trim() == target {
        short.to_owned()
    } else {
        target.to_owned()
    })
}

/// Refuses a merge or rebase with `target` that runs what the repository sets up outside
/// trusted folders; the `-c` options for it.
async fn merge_overrides(r: &Runner, root: &str, target: &str) -> CmdResult<Vec<String>> {
    if !r.trusted() {
        refuse_merge_drivers(r, root).await?;
        let cfg = repo_config(r, root).await?;
        refuse_filtered_checkout(r, root, &cfg.filters, target).await?;
    }
    commit_overrides(r, root, "false").await
}

/// How a command that may stop on conflicts ended (`what`: the git command, for errors).
async fn merge_outcome(
    r: &Runner,
    root: &str,
    what: &str,
    before: Option<String>,
    out: &super::GitOutput,
) -> CmdResult<GitMergeResult> {
    let said = format!("{}\n{}", text(&out.stdout), text(&out.stderr));
    let conflicts = conflicted(r, root).await?;
    if !out.ok() && conflicts.is_empty() {
        if blocked_by_changes(&said) {
            return Err(CmdError::new(
                ErrorCode::Conflict,
                "your local changes would be overwritten",
            ));
        }
        if said.contains("could not sign")
            || said.contains("failed to sign")
            || said.contains("gpg failed")
        {
            return Err(commit_error(out, r.trusted()));
        }
        // A rebase that stopped to edit a commit (`edit` in a todo list made in a terminal).
        if operation_at(r, root).await?.is_some() && what != "merge" {
            return Ok(GitMergeResult {
                updated: rev(r, root, "HEAD").await? != before,
                conflicts,
                stopped: true,
            });
        }
        return Err(super::git_error_lines(what, out, 12));
    }
    Ok(GitMergeResult {
        updated: rev(r, root, "HEAD").await? != before,
        stopped: !conflicts.is_empty(),
        conflicts,
    })
}

/// Merges `target` into the current branch of the repository at `root` (`git merge --no-edit`:
/// fast-forwards when it can, as `merge.ff` says). With `autostash`, local changes are stashed
/// first and put back after.
pub(crate) async fn merge(
    r: &Runner,
    root: &str,
    target: &str,
    autostash: bool,
) -> CmdResult<GitMergeResult> {
    check_target(target)?;
    current_branch(r, root).await?.ok_or_else(no_branch)?;
    let extra = merge_overrides(r, root, target).await?;
    let before = rev(r, root, "HEAD").await?;
    let name = merge_name(r, root, target).await?;
    let mut args = vec!["-C", root, "merge", "--no-edit"];
    if autostash {
        args.push("--autostash");
    }
    args.extend(["--", &name]);
    let out = r.run(&extra, &args, MAX_SMALL_OUTPUT, None, true).await?;
    merge_outcome(r, root, "merge", before, &out).await
}

/// What a fast-forward did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitFastForward {
    /// The branch already had everything.
    UpToDate,
    Forwarded,
    /// Both have commits of their own: nothing changed.
    Diverged,
}

/// Whether git refused a fast-forward because the branches diverged.
fn not_fast_forward(said: &str) -> bool {
    said.contains("Not possible to fast-forward") || said.contains("Diverging branches")
}

/// Moves the current branch of the repository at `root` forward to `target` when it is behind
/// it, and only then (`git merge --ff-only`): never a merge commit.
pub(crate) async fn fast_forward(
    r: &Runner,
    root: &str,
    target: &str,
) -> CmdResult<GitFastForward> {
    check_target(target)?;
    current_branch(r, root).await?.ok_or_else(no_branch)?;
    let extra = merge_overrides(r, root, target).await?;
    let before = rev(r, root, "HEAD").await?;
    let name = merge_name(r, root, target).await?;
    let args = ["-C", root, "merge", "--ff-only", "--no-edit", "--", &name];
    let out = r.run(&extra, &args, MAX_SMALL_OUTPUT, None, true).await?;
    if out.ok() {
        return Ok(if rev(r, root, "HEAD").await? == before {
            GitFastForward::UpToDate
        } else {
            GitFastForward::Forwarded
        });
    }
    let said = format!("{}\n{}", text(&out.stdout), text(&out.stderr));
    if not_fast_forward(&said) {
        return Ok(GitFastForward::Diverged);
    }
    if blocked_by_changes(&said) {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            "your local changes would be overwritten",
        ));
    }
    Err(git_error("merge", &out))
}

/// Rebases the current branch of the repository at `root` onto `target` (`git rebase`). With
/// `autostash`, local changes are stashed first and put back after.
pub(crate) async fn rebase(
    r: &Runner,
    root: &str,
    target: &str,
    autostash: bool,
) -> CmdResult<GitMergeResult> {
    check_target(target)?;
    current_branch(r, root).await?.ok_or_else(no_branch)?;
    let extra = merge_overrides(r, root, target).await?;
    let before = rev(r, root, "HEAD").await?;
    let mut args = vec!["-C", root, "rebase"];
    if autostash {
        args.push("--autostash");
    }
    // `git rebase` has no `--` before its upstream: the name is checked (never an option).
    args.push(target);
    let out = r.run(&extra, &args, MAX_SMALL_OUTPUT, None, true).await?;
    merge_outcome(r, root, "rebase", before, &out).await
}

/// What to do with the operation in progress.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitOperationStep {
    /// Goes on, once the conflicts are resolved and staged (a merge commits, with git's
    /// message).
    Continue,
    /// A rebase, cherry-pick or revert: leaves out the commit it stopped at.
    Skip,
    /// Puts everything back as it was before the operation started.
    Abort,
}

/// Continues, skips or aborts the operation in progress in the repository at `root`.
pub(crate) async fn step(
    r: &Runner,
    root: &str,
    step: GitOperationStep,
) -> CmdResult<GitMergeResult> {
    let Some(op) = operation_at(r, root).await? else {
        return Err(CmdError::new(
            ErrorCode::NotFound,
            "no merge or rebase is in progress",
        ));
    };
    let cmd = match op.kind {
        GitOperationKind::Merge => "merge",
        GitOperationKind::Rebase => "rebase",
        GitOperationKind::CherryPick => "cherry-pick",
        GitOperationKind::Revert => "revert",
    };
    let before = rev(r, root, "HEAD").await?;
    let out = match step {
        GitOperationStep::Abort => {
            let extra = commit_overrides(r, root, "false").await?;
            r.run(
                &extra,
                &["-C", root, cmd, "--abort"],
                MAX_SMALL_OUTPUT,
                None,
                true,
            )
            .await?
        }
        GitOperationStep::Skip => {
            if op.kind == GitOperationKind::Merge {
                return Err(CmdError::invalid(
                    "a merge cannot skip: continue or abort it",
                ));
            }
            let extra = commit_overrides(r, root, ":").await?;
            r.run(
                &extra,
                &["-C", root, cmd, "--skip"],
                MAX_SMALL_OUTPUT,
                None,
                true,
            )
            .await?
        }
        GitOperationStep::Continue => {
            if !conflicted(r, root).await?.is_empty() {
                return Err(CmdError::new(
                    ErrorCode::Conflict,
                    "resolve the conflicts and stage the files first",
                ));
            }
            // Keeps the message git proposes; commits as a commit does (hooks only in trusted
            // folders).
            let extra = commit_overrides(r, root, ":").await?;
            let mut args = vec!["-C", root];
            if op.kind == GitOperationKind::Merge {
                args.extend(["commit", "--no-edit"]);
                if !r.trusted() {
                    args.push("--no-verify");
                }
            } else {
                args.extend([cmd, "--continue"]);
            }
            r.run(&extra, &args, MAX_SMALL_OUTPUT, None, true).await?
        }
    };
    if step == GitOperationStep::Abort {
        if !out.ok() {
            return Err(git_error(cmd, &out));
        }
        return Ok(GitMergeResult {
            updated: rev(r, root, "HEAD").await? != before,
            ..GitMergeResult::default()
        });
    }
    if !out.ok() && text(&out.stderr).contains("nothing to commit") {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            "nothing is staged for this commit: stage the resolved files, or skip the commit",
        ));
    }
    merge_outcome(r, root, cmd, before, &out).await
}

/// Renames local branch `from` of the repository at `root` to `to` (its upstream and reflog go
/// with it). Never over an existing branch.
pub(crate) async fn rename_branch(r: &Runner, root: &str, from: &str, to: &str) -> CmdResult<()> {
    check_branch_name(from)?;
    check_branch_name(to)?;
    let ok = r
        .git(
            &[],
            &["-C", root, "check-ref-format", "--branch", to],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !ok.ok() {
        return Err(CmdError::invalid(format!(
            "“{to}” is not a valid branch name"
        )));
    }
    let out = r
        .git(
            &[],
            &["-C", root, "branch", "-m", from, to],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if out.ok() {
        return Ok(());
    }
    if text(&out.stderr).contains("already exists") {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            format!("there is a branch named “{to}” already"),
        ));
    }
    Err(git_error("branch", &out))
}

/// Deletes local branch `name` of the repository at `root`. Without `force`, a branch whose
/// commits are not merged (into its upstream, or `HEAD`) is kept: the error's code is
/// [`ErrorCode::Conflict`].
pub(crate) async fn delete_branch(
    r: &Runner,
    root: &str,
    name: &str,
    force: bool,
) -> CmdResult<()> {
    check_branch_name(name)?;
    let flag = if force { "-D" } else { "-d" };
    let out = r
        .git(&[], &["-C", root, "branch", flag, name], MAX_SMALL_OUTPUT)
        .await?;
    if out.ok() {
        return Ok(());
    }
    let err = text(&out.stderr);
    if err.contains("not fully merged") {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            format!("“{name}” has commits that are not merged"),
        ));
    }
    let lower = err.to_ascii_lowercase();
    if lower.contains("checked out") || lower.contains("cannot delete branch") {
        return Err(CmdError::invalid(format!(
            "“{name}” is checked out: switch to another branch first"
        )));
    }
    Err(git_error("branch", &out))
}

/// Merges branch (or other revision) `target` into the current branch of the repository at
/// `root`. Local changes in the way fail with code `conflict`; with `autostash` they are
/// stashed first and put back after. Stops on conflicts (see the result).
#[tauri::command]
#[specta::specta]
pub async fn git_merge(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    target: String,
    autostash: bool,
) -> CmdResult<GitMergeResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    merge(&r, &root, &target, autostash).await
}

/// Fast-forwards the current branch of the repository at `root` to `target` (see
/// [`fast_forward`]).
#[tauri::command]
#[specta::specta]
pub async fn git_fast_forward(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    target: String,
) -> CmdResult<GitFastForward> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    fast_forward(&r, &root, &target).await
}

/// Rebases the current branch of the repository at `root` onto `target`, as [`git_merge`]
/// merges.
#[tauri::command]
#[specta::specta]
pub async fn git_rebase(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    target: String,
    autostash: bool,
) -> CmdResult<GitMergeResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    rebase(&r, &root, &target, autostash).await
}

/// Continues, skips or aborts the merge, rebase, cherry-pick or revert in progress in the
/// repository at `root`.
#[tauri::command]
#[specta::specta]
pub async fn git_operation_step(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    step: GitOperationStep,
) -> CmdResult<GitMergeResult> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    self::step(&r, &root, step).await
}

/// Renames local branch `from` of the repository at `root` to `to`.
#[tauri::command]
#[specta::specta]
pub async fn git_branch_rename(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    from: String,
    to: String,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    rename_branch(&r, &root, &from, &to).await
}

/// Deletes local branch `name` of the repository at `root` (unmerged ones only with `force`).
#[tauri::command]
#[specta::specta]
pub async fn git_branch_delete(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    name: String,
    force: bool,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    delete_branch(&r, &root, &name, force).await
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::tests::setup;
    use super::*;
    use std::path::Path;

    fn files(set: &[(&str, &str)]) -> Vec<Option<String>> {
        STATE_FILES
            .iter()
            .map(|n| {
                set.iter()
                    .find(|(k, _)| k == n)
                    .map(|(_, v)| (*v).to_owned())
            })
            .collect()
    }

    #[test]
    fn reads_what_is_in_progress() {
        assert_eq!(operation_from(&files(&[])), None);
        let merge = operation_from(&files(&[
            ("MERGE_HEAD", "abc\n"),
            (
                "MERGE_MSG",
                "Merge branch 'x'\n\n# Conflicts:\n#\tf.txt\n# Please enter a message\n",
            ),
        ]))
        .expect("merge");
        assert_eq!(merge.kind, GitOperationKind::Merge);
        assert_eq!(
            merge.message.as_deref(),
            Some("Merge branch 'x'\n\n# Conflicts:")
        );
        let rebase = operation_from(&files(&[
            ("rebase-merge", ""),
            ("rebase-merge/msgnum", "2\n"),
            ("rebase-merge/end", "5\n"),
            ("rebase-merge/head-name", "refs/heads/feature\n"),
            ("MERGE_MSG", "pick\n"),
        ]))
        .expect("rebase");
        assert_eq!(rebase.kind, GitOperationKind::Rebase);
        assert_eq!((rebase.step, rebase.total), (Some(2), Some(5)));
        assert_eq!(rebase.branch.as_deref(), Some("feature"));
        assert_eq!(rebase.message, None);
        // `git am` is not a rebase.
        assert_eq!(
            operation_from(&files(&[
                ("rebase-apply", ""),
                ("rebase-apply/applying", "")
            ])),
            None
        );
        assert_eq!(
            operation_from(&files(&[("CHERRY_PICK_HEAD", "abc")])).map(|o| o.kind),
            Some(GitOperationKind::CherryPick)
        );
    }

    #[test]
    fn reads_state_files_from_hosts() {
        let out = b"N\0D\0Fhello\nworld\0F\0";
        assert_eq!(
            super::super::parse_state_files(out, 5),
            vec![
                None,
                Some(String::new()),
                Some("hello\nworld".to_owned()),
                Some(String::new()),
                None
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_hosts_script_reads_state_files() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path();
        std::fs::create_dir(dir.join("rebase-merge")).expect("mkdir");
        std::fs::write(dir.join("rebase-merge").join("msgnum"), "3\n").expect("write");
        std::fs::write(dir.join("MERGE_MSG"), "it's \"quoted\" $HOME\n").expect("write");
        let git_dir = dir.to_string_lossy().into_owned();
        let names = [
            "MERGE_HEAD",
            "rebase-merge",
            "rebase-merge/msgnum",
            "MERGE_MSG",
        ];
        let script = super::super::state_script(&git_dir, &names, 64);
        let out = std::process::Command::new("sh")
            .arg("-s")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut c| {
                use std::io::Write as _;
                c.stdin
                    .take()
                    .expect("stdin")
                    .write_all(script.as_bytes())?;
                c.wait_with_output()
            })
            .expect("sh runs");
        assert_eq!(
            super::super::parse_state_files(&out.stdout, names.len()),
            vec![
                None,
                Some(String::new()),
                Some("3\n".to_owned()),
                Some("it's \"quoted\" $HOME\n".to_owned()),
            ]
        );
    }

    /// A repository on `main` with `f.txt` (three lines) and branch `feature` that changes
    /// its first line (and `other`, which changes its last).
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
        setup(git, dir, &["switch", "-q", "-c", "feature"]);
        std::fs::write(dir.join("f.txt"), "ONE\ntwo\nthree\n").expect("write");
        setup(git, dir, &["commit", "-q", "-am", "shout"]);
        setup(git, dir, &["switch", "-q", "main"]);
        let path = dir.to_string_lossy().into_owned();
        (tmp, path)
    }

    fn commit_on_main(git: &Path, dir: &str, content: &str) {
        std::fs::write(Path::new(dir).join("f.txt"), content).expect("write");
        setup(git, Path::new(dir), &["commit", "-q", "-am", "on main"]);
    }

    #[tokio::test]
    async fn merges_and_continues_after_conflicts() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let r = Runner::Local(git.clone());
        // Fast-forward.
        let res = merge(&r, &dir, "refs/heads/feature", false)
            .await
            .expect("merge");
        assert!(res.updated && res.conflicts.is_empty());
        // A conflict: stops, says so, and git's message names the branch.
        setup(
            &git,
            Path::new(&dir),
            &["switch", "-q", "-c", "side", "HEAD~1"],
        );
        commit_on_main(&git, &dir, "uno\ntwo\nthree\n");
        let res = merge(&r, &dir, "refs/heads/main", false)
            .await
            .expect("merge");
        assert_eq!(res.conflicts, vec!["f.txt".to_owned()]);
        let st = super::super::status(&r, &dir)
            .await
            .expect("status")
            .expect("repo");
        let op = st.operation.expect("merging");
        assert_eq!(op.kind, GitOperationKind::Merge);
        assert!(
            op.message
                .as_deref()
                .unwrap_or_default()
                .starts_with("Merge branch 'main'"),
            "{op:?}"
        );
        // Not resolved yet: continuing is refused.
        let e = step(&r, &dir, GitOperationStep::Continue)
            .await
            .expect_err("unresolved");
        assert_eq!(e.code, ErrorCode::Conflict);
        std::fs::write(Path::new(&dir).join("f.txt"), "UNO\ntwo\nthree\n").expect("write");
        setup(&git, Path::new(&dir), &["add", "f.txt"]);
        let res = step(&r, &dir, GitOperationStep::Continue)
            .await
            .expect("continue");
        assert!(res.updated && res.conflicts.is_empty());
        let st = super::super::status(&r, &dir)
            .await
            .expect("status")
            .expect("repo");
        assert_eq!(st.operation, None);
        let msg = setup_out(&git, &dir, &["log", "-1", "--format=%s %p"]);
        assert!(msg.starts_with("Merge branch 'main' into side"), "{msg}");
        // A tag with a branch's name: the branch is merged, by its full name.
        setup(&git, Path::new(&dir), &["tag", "feature", "HEAD~2"]);
        assert_eq!(
            merge_name(&r, &dir, "refs/heads/feature")
                .await
                .expect("name"),
            "refs/heads/feature"
        );
        assert_eq!(
            merge_name(&r, &dir, "refs/heads/main").await.expect("name"),
            "main"
        );
    }

    fn setup_out(git: &Path, dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new(git)
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .expect("git runs");
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    #[tokio::test]
    async fn rebases_aborts_and_skips() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let r = Runner::Local(git.clone());
        commit_on_main(&git, &dir, "one\ntwo\nTHREE\n");
        setup(&git, Path::new(&dir), &["switch", "-q", "feature"]);
        // No conflict: rebased.
        let res = rebase(&r, &dir, "refs/heads/main", false)
            .await
            .expect("rebase");
        assert!(res.updated && res.conflicts.is_empty());
        assert_eq!(
            std::fs::read_to_string(Path::new(&dir).join("f.txt")).expect("read"),
            "ONE\ntwo\nTHREE\n"
        );
        // A conflict: stopped at step 1 of 1, then aborted.
        setup(&git, Path::new(&dir), &["switch", "-q", "main"]);
        commit_on_main(&git, &dir, "Eins\ntwo\nTHREE\n");
        setup(&git, Path::new(&dir), &["switch", "-q", "feature"]);
        let res = rebase(&r, &dir, "refs/heads/main", false)
            .await
            .expect("rebase");
        assert_eq!(res.conflicts, vec!["f.txt".to_owned()]);
        let op = super::super::status(&r, &dir)
            .await
            .expect("status")
            .expect("repo")
            .operation
            .expect("rebasing");
        assert_eq!(op.kind, GitOperationKind::Rebase);
        assert_eq!((op.step, op.total), (Some(1), Some(1)));
        assert_eq!(op.branch.as_deref(), Some("feature"));
        step(&r, &dir, GitOperationStep::Abort)
            .await
            .expect("abort");
        assert_eq!(
            std::fs::read_to_string(Path::new(&dir).join("f.txt")).expect("read"),
            "ONE\ntwo\nTHREE\n"
        );
        // Again, and the commit skipped: the branch is main's.
        rebase(&r, &dir, "refs/heads/main", false)
            .await
            .expect("rebase");
        let res = step(&r, &dir, GitOperationStep::Skip).await.expect("skip");
        assert!(res.conflicts.is_empty());
        assert_eq!(
            std::fs::read_to_string(Path::new(&dir).join("f.txt")).expect("read"),
            "Eins\ntwo\nTHREE\n"
        );
        // Local changes in the way.
        setup(
            &git,
            Path::new(&dir),
            &["switch", "-q", "-c", "late", "HEAD~1"],
        );
        std::fs::write(Path::new(&dir).join("f.txt"), "local\n").expect("write");
        let e = merge(&r, &dir, "refs/heads/main", false)
            .await
            .expect_err("blocked");
        assert_eq!(e.code, ErrorCode::Conflict);
        let res = merge(&r, &dir, "refs/heads/main", true)
            .await
            .expect("autostash");
        assert!(res.updated);
    }

    #[tokio::test]
    async fn renames_and_deletes_branches() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let r = Runner::Local(git.clone());
        rename_branch(&r, &dir, "feature", "feature/loud")
            .await
            .expect("rename");
        let e = rename_branch(&r, &dir, "feature/loud", "main")
            .await
            .expect_err("exists");
        assert_eq!(e.code, ErrorCode::Conflict);
        assert!(rename_branch(&r, &dir, "main", "-x").await.is_err());
        // Not merged: kept unless forced.
        let e = delete_branch(&r, &dir, "feature/loud", false)
            .await
            .expect_err("unmerged");
        assert_eq!(e.code, ErrorCode::Conflict);
        delete_branch(&r, &dir, "feature/loud", true)
            .await
            .expect("forced");
        let e = delete_branch(&r, &dir, "main", true)
            .await
            .expect_err("current");
        assert_eq!(e.code, ErrorCode::Invalid);
    }
}
