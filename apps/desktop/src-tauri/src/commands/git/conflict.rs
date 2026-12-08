// SPDX-License-Identifier: GPL-3.0-or-later
//! Files with conflicts: the versions git keeps of them (the common base, ours and theirs),
//! what the two sides are called, and taking one side for a whole file.
//!
//! A conflicted file has up to three entries in the index: stage 1 (the version both sides
//! started from), stage 2 (ours: what is checked out) and stage 3 (theirs: what is merged in,
//! or the commit a rebase, cherry-pick or revert applies). Which of them are there says what
//! the conflict is (both changed it, one deleted it, both added it).

use super::{
    MAX_ORIGINAL, MAX_SMALL_OUTPUT, Runner, branch, check_rel, for_paths, git_error, is_hex,
    refuse_filtered, repo_config, text,
};
use crate::commands::files::FsSource;
use crate::error::{CmdError, CmdResult};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;

/// What a conflict is about: which sides changed, added or deleted the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitConflict {
    BothModified,
    BothAdded,
    AddedByUs,
    AddedByThem,
    DeletedByUs,
    DeletedByThem,
    BothDeleted,
}

impl GitConflict {
    /// From the `XY` code of an unmerged entry in `git status` (`UU`, `AA`, `DU`…).
    pub(crate) fn from_xy(xy: &[u8]) -> Option<Self> {
        Some(match xy {
            b"UU" => Self::BothModified,
            b"AA" => Self::BothAdded,
            b"AU" => Self::AddedByUs,
            b"UA" => Self::AddedByThem,
            b"DU" => Self::DeletedByUs,
            b"UD" => Self::DeletedByThem,
            b"DD" => Self::BothDeleted,
            _ => return None,
        })
    }

    /// From the stages the index has for the file (base, ours, theirs).
    fn from_stages(base: bool, ours: bool, theirs: bool) -> Option<Self> {
        Some(match (base, ours, theirs) {
            (true, true, true) => Self::BothModified,
            (false, true, true) => Self::BothAdded,
            (false, true, false) => Self::AddedByUs,
            (false, false, true) => Self::AddedByThem,
            (true, false, true) => Self::DeletedByUs,
            (true, true, false) => Self::DeletedByThem,
            (true, false, false) => Self::BothDeleted,
            (false, false, false) => return None,
        })
    }
}

/// One version of a conflicted file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitBlob {
    /// Its text; `None` when it is not text or larger than 4 MiB.
    pub text: Option<String>,
}

/// A conflicted file: its versions (`None` where that side has no file) and what the sides
/// are called.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitConflictFile {
    pub kind: GitConflict,
    /// The version both sides started from (none when both added the file).
    pub base: Option<GitBlob>,
    /// What is checked out: the current branch (in a rebase, what it rebases onto).
    pub ours: Option<GitBlob>,
    /// What comes in: the branch merged, or the commit a rebase, cherry-pick or revert applies.
    pub theirs: Option<GitBlob>,
    /// Ours, named: a branch (`main`) or a commit (`a1b2c3d`).
    pub ours_name: Option<String>,
    /// Theirs, named: a branch, or a commit and its subject (`a1b2c3d Fix the parser`).
    pub theirs_name: Option<String>,
}

/// Which side of a conflicted file to take as a whole ([`git_resolve`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitResolution {
    /// Ours (deleting the file when ours deleted it).
    Ours,
    /// Theirs (deleting the file when theirs deleted it).
    Theirs,
    /// Neither: the file is deleted.
    Delete,
}

/// An index entry of a conflicted file: its stage (1 base, 2 ours, 3 theirs) and blob.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Stage {
    stage: u8,
    oid: String,
}

/// Parses `git ls-files -u -z` (`<mode> <oid> <stage>\t<path>` records).
fn parse_stages(out: &[u8]) -> Vec<Stage> {
    out.split(|&b| b == 0)
        .filter_map(|rec| {
            let rec = text(rec);
            let (meta, _path) = rec.split_once('\t')?;
            let mut it = meta.split(' ');
            let _mode = it.next()?;
            let oid = it.next()?;
            let stage: u8 = it.next()?.parse().ok()?;
            ((1..=3).contains(&stage) && is_hex(oid)).then(|| Stage {
                stage,
                oid: oid.to_owned(),
            })
        })
        .collect()
}

/// The conflict stages of `rel` (relative to repository root `root`).
async fn stages(r: &Runner, root: &str, rel: &str) -> CmdResult<Vec<Stage>> {
    let out = r
        .git(
            &[],
            &["-C", root, "ls-files", "-u", "-z", "--", rel],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !out.ok() || out.cut {
        return Err(git_error("ls-files", &out));
    }
    Ok(parse_stages(&out.stdout))
}

/// Blob `oid` as a version of the file.
async fn blob(r: &Runner, root: &str, oid: &str) -> CmdResult<GitBlob> {
    let out = r
        .git(&[], &["-C", root, "cat-file", "blob", oid], MAX_ORIGINAL)
        .await?;
    if !out.ok() {
        return Err(git_error("cat-file", &out));
    }
    let text = if out.cut {
        None
    } else {
        sftp_engine::text::decode(&out.stdout).map(|(s, _)| s)
    };
    Ok(GitBlob { text })
}

/// The first line of `git … ` output, if it succeeded and is not empty.
async fn first_line(r: &Runner, args: &[&str]) -> CmdResult<Option<String>> {
    let out = r.git(&[], args, MAX_SMALL_OUTPUT).await?;
    Ok(out
        .ok()
        .then(|| {
            text(&out.stdout)
                .lines()
                .next()
                .unwrap_or_default()
                .trim()
                .to_owned()
        })
        .filter(|l| !l.is_empty()))
}

/// A branch's name for `rev` (a branch tip: `main`, `origin/main`); `None` when no branch is
/// at it.
async fn branch_at(r: &Runner, root: &str, rev: &str) -> CmdResult<Option<String>> {
    let name = first_line(
        r,
        &[
            "-C",
            root,
            "name-rev",
            "--name-only",
            "--no-undefined",
            "--refs=refs/heads/*",
            "--refs=refs/remotes/*",
            rev,
        ],
    )
    .await?;
    Ok(name
        .filter(|n| !n.contains(['~', '^']))
        .map(|n| n.strip_prefix("remotes/").unwrap_or(&n).to_owned()))
}

/// Commit `rev`, short: `a1b2c3d Fix the parser`.
async fn commit_line(r: &Runner, root: &str, rev: &str) -> CmdResult<Option<String>> {
    first_line(
        r,
        &[
            "-C",
            root,
            "log",
            "-1",
            "--no-show-signature",
            "--format=%h %s",
            rev,
            "--",
        ],
    )
    .await
}

/// The commit `name` (`MERGE_HEAD`…) is at, if git has it.
async fn pseudo_ref(r: &Runner, root: &str, name: &str) -> CmdResult<Option<String>> {
    let oid = first_line(r, &["-C", root, "rev-parse", "-q", "--verify", name]).await?;
    Ok(oid.filter(|o| is_hex(o)))
}

/// What ours and theirs are called in the repository at `root`, from what is in progress.
async fn side_names(r: &Runner, root: &str) -> CmdResult<(Option<String>, Option<String>)> {
    let current =
        match first_line(r, &["-C", root, "symbolic-ref", "-q", "--short", "HEAD"]).await? {
            Some(b) => Some(b),
            None => first_line(r, &["-C", root, "rev-parse", "--short", "HEAD"]).await?,
        };
    let Some(git_dir) = first_line(r, &["-C", root, "rev-parse", "--absolute-git-dir"]).await?
    else {
        return Ok((current, None));
    };
    let op = branch::operation(r, &git_dir).await?.map(|o| o.kind);
    use branch::GitOperationKind as K;
    Ok(match op {
        Some(K::Merge) => {
            let theirs = match pseudo_ref(r, root, "MERGE_HEAD").await? {
                Some(oid) => match branch_at(r, root, &oid).await? {
                    Some(b) => Some(b),
                    None => commit_line(r, root, &oid).await?,
                },
                None => None,
            };
            (current, theirs)
        }
        Some(K::Rebase) => {
            // Ours is what the commits are replayed onto; theirs is the commit replayed.
            let onto = r
                .state_files(
                    &git_dir,
                    &["rebase-merge/onto", "rebase-apply/onto"],
                    MAX_SMALL_OUTPUT,
                )
                .await?
                .into_iter()
                .flatten()
                .map(|s| s.trim().to_owned())
                .find(|s| is_hex(s));
            let ours = match onto {
                Some(oid) => match branch_at(r, root, &oid).await? {
                    Some(b) => Some(b),
                    None => commit_line(r, root, &oid).await?,
                },
                None => current,
            };
            let theirs = match pseudo_ref(r, root, "REBASE_HEAD").await? {
                Some(oid) => commit_line(r, root, &oid).await?,
                None => None,
            };
            (ours, theirs)
        }
        Some(K::CherryPick | K::Revert) => {
            let name = if op == Some(K::CherryPick) {
                "CHERRY_PICK_HEAD"
            } else {
                "REVERT_HEAD"
            };
            let theirs = match pseudo_ref(r, root, name).await? {
                Some(oid) => commit_line(r, root, &oid).await?,
                None => None,
            };
            (current, theirs)
        }
        // Applying a stash, or the state files are gone: theirs has no name.
        None => (current, None),
    })
}

/// The versions of conflicted file `path` (relative to repository root `root`); `None` when it
/// has no conflict.
pub(crate) async fn conflict(
    r: &Runner,
    root: &str,
    path: &str,
) -> CmdResult<Option<GitConflictFile>> {
    let rel = check_rel(path)?;
    let st = stages(r, root, &rel).await?;
    let has = |n: u8| st.iter().any(|s| s.stage == n);
    let Some(kind) = GitConflict::from_stages(has(1), has(2), has(3)) else {
        return Ok(None);
    };
    let mut versions: [Option<GitBlob>; 3] = [None, None, None];
    for s in &st {
        versions[usize::from(s.stage - 1)] = Some(blob(r, root, &s.oid).await?);
    }
    let [base, ours, theirs] = versions;
    let (ours_name, theirs_name) = side_names(r, root).await?;
    Ok(Some(GitConflictFile {
        kind,
        base,
        ours,
        theirs,
        ours_name,
        theirs_name,
    }))
}

/// Resolves conflicted file `path` (relative to repository root `root`) by taking one side as
/// a whole (or deleting it), and marks it resolved.
pub(crate) async fn resolve(
    r: &Runner,
    root: &str,
    path: &str,
    how: GitResolution,
) -> CmdResult<()> {
    let rel = check_rel(path)?;
    let st = stages(r, root, &rel).await?;
    if st.is_empty() {
        return Err(CmdError::invalid(format!("{rel} has no conflict")));
    }
    let paths = [rel];
    let cfg = repo_config(r, root).await?;
    let side = match how {
        GitResolution::Ours => Some((2, "--ours")),
        GitResolution::Theirs => Some((3, "--theirs")),
        GitResolution::Delete => None,
    };
    match side {
        // That side has the file: it is written as that side has it, and staged.
        Some((n, flag)) if st.iter().any(|s| s.stage == n) => {
            refuse_filtered(r, root, &cfg.filters, &paths).await?;
            for_paths(r, root, &cfg.overrides, &["checkout", flag], &paths).await?;
            for_paths(r, root, &cfg.overrides, &["add"], &paths).await
        }
        // Deleted on that side, or deleting it: gone from the index and the folder.
        _ => for_paths(r, root, &cfg.overrides, &["rm", "-q", "-f"], &paths).await,
    }
}

/// The versions of conflicted file `path` (relative to repository root `root`), and what its
/// sides are called; `None` when it has no conflict.
#[tauri::command]
#[specta::specta]
pub async fn git_conflict(
    app: AppHandle,
    source: FsSource,
    root: String,
    path: String,
) -> CmdResult<Option<GitConflictFile>> {
    super::check_path(&root)?;
    let r = super::need_runner(&app, &source, &root).await?;
    conflict(&r, &root, &path).await
}

/// Resolves conflicted file `path` (relative to repository root `root`) by taking ours or
/// theirs as a whole, or deleting it; it is staged (marked resolved).
#[tauri::command]
#[specta::specta]
pub async fn git_resolve(
    app: AppHandle,
    source: FsSource,
    root: String,
    path: String,
    how: GitResolution,
) -> CmdResult<()> {
    super::check_path(&root)?;
    let r = super::need_runner(&app, &source, &root).await?;
    resolve(&r, &root, &path, how).await
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::tests::setup;
    use super::*;
    use std::path::Path;

    #[test]
    fn reads_conflict_kinds() {
        assert_eq!(GitConflict::from_xy(b"UU"), Some(GitConflict::BothModified));
        assert_eq!(GitConflict::from_xy(b"DU"), Some(GitConflict::DeletedByUs));
        assert_eq!(
            GitConflict::from_xy(b"UD"),
            Some(GitConflict::DeletedByThem)
        );
        assert_eq!(GitConflict::from_xy(b"M."), None);
        assert_eq!(
            GitConflict::from_stages(false, true, true),
            Some(GitConflict::BothAdded)
        );
        assert_eq!(
            GitConflict::from_stages(true, false, false),
            Some(GitConflict::BothDeleted)
        );
        assert_eq!(GitConflict::from_stages(false, false, false), None);
        let out = b"100644 1111111111111111111111111111111111111111 1\ta b.txt\0\
100644 2222222222222222222222222222222222222222 2\ta b.txt\0\
100644 3333333333333333333333333333333333333333 3\ta b.txt\0";
        let st = parse_stages(out);
        assert_eq!(st.len(), 3);
        assert_eq!(st[2].stage, 3);
        assert!(st[0].oid.starts_with("1111"));
        assert!(parse_stages(b"garbage\0").is_empty());
    }

    /// A repository on `main` with `f.txt`, `gone.txt` and `img.bin`; branch `feature`
    /// changes `f.txt` and `img.bin` and deletes nothing, `main` changes them otherwise and
    /// deletes `gone.txt` that `feature` changes.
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
        std::fs::write(dir.join("gone.txt"), "keep me\n").expect("write");
        std::fs::write(dir.join("img.bin"), b"\x00\x01base").expect("write");
        setup(git, dir, &["add", "."]);
        setup(git, dir, &["commit", "-q", "-m", "first"]);
        setup(git, dir, &["switch", "-q", "-c", "feature"]);
        std::fs::write(dir.join("f.txt"), "one\nTWO\nthree\n").expect("write");
        std::fs::write(dir.join("gone.txt"), "keep me, changed\n").expect("write");
        std::fs::write(dir.join("img.bin"), b"\x00\x01theirs").expect("write");
        setup(git, dir, &["commit", "-q", "-am", "Shout two"]);
        setup(git, dir, &["switch", "-q", "main"]);
        std::fs::write(dir.join("f.txt"), "one\n2\nthree\n").expect("write");
        std::fs::write(dir.join("img.bin"), b"\x00\x01ours").expect("write");
        setup(git, dir, &["rm", "-q", "gone.txt"]);
        setup(git, dir, &["commit", "-q", "-am", "Number two"]);
        let path = dir.to_string_lossy().into_owned();
        (tmp, path)
    }

    /// Runs `git` in `dir`, letting it fail (a merge that stops on conflicts).
    fn try_git(git: &Path, dir: &str, args: &[&str]) {
        let _ = std::process::Command::new(git)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("HOME", dir)
            .output()
            .expect("git runs");
    }

    #[tokio::test]
    async fn reads_the_versions_of_a_merge_conflict_and_takes_a_side() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        try_git(&git, &dir, &["merge", "-q", "feature"]);
        let r = Runner::Local(git.clone());

        let f = conflict(&r, &dir, "f.txt")
            .await
            .expect("read")
            .expect("conflict");
        assert_eq!(f.kind, GitConflict::BothModified);
        let t = |b: &Option<GitBlob>| b.as_ref().and_then(|b| b.text.clone());
        assert_eq!(t(&f.base).as_deref(), Some("one\ntwo\nthree\n"));
        assert_eq!(t(&f.ours).as_deref(), Some("one\n2\nthree\n"));
        assert_eq!(t(&f.theirs).as_deref(), Some("one\nTWO\nthree\n"));
        assert_eq!(f.ours_name.as_deref(), Some("main"));
        assert_eq!(f.theirs_name.as_deref(), Some("feature"));

        let gone = conflict(&r, &dir, "gone.txt")
            .await
            .expect("read")
            .expect("conflict");
        assert_eq!(gone.kind, GitConflict::DeletedByUs);
        assert!(gone.ours.is_none());
        assert_eq!(t(&gone.theirs).as_deref(), Some("keep me, changed\n"));

        let img = conflict(&r, &dir, "img.bin")
            .await
            .expect("read")
            .expect("conflict");
        assert!(
            img.ours.as_ref().is_some_and(|b| b.text.is_none()),
            "not text"
        );

        // A file without a conflict.
        let d = Path::new(&dir);
        std::fs::write(d.join("plain.txt"), "x\n").expect("write");
        assert!(
            conflict(&r, &dir, "plain.txt")
                .await
                .expect("read")
                .is_none()
        );
        assert!(conflict(&r, &dir, "../escape").await.is_err());

        // Theirs for the binary file, ours (deleted) for the other: both resolved.
        resolve(&r, &dir, "img.bin", GitResolution::Theirs)
            .await
            .expect("theirs");
        assert_eq!(
            std::fs::read(d.join("img.bin")).expect("img"),
            b"\x00\x01theirs"
        );
        resolve(&r, &dir, "gone.txt", GitResolution::Ours)
            .await
            .expect("ours: deleted");
        assert!(!d.join("gone.txt").exists());
        resolve(&r, &dir, "f.txt", GitResolution::Ours)
            .await
            .expect("ours");
        assert_eq!(
            std::fs::read_to_string(d.join("f.txt")).expect("f"),
            "one\n2\nthree\n"
        );
        assert!(
            super::super::remote::conflicted(&r, &dir)
                .await
                .expect("left")
                .is_empty()
        );
        // Nothing left to resolve.
        assert!(
            resolve(&r, &dir, "f.txt", GitResolution::Theirs)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn names_the_sides_of_a_rebase_and_a_cherry_pick() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let r = Runner::Local(git.clone());
        try_git(&git, &dir, &["cherry-pick", "feature"]);
        let f = conflict(&r, &dir, "f.txt")
            .await
            .expect("read")
            .expect("conflict");
        assert_eq!(f.ours_name.as_deref(), Some("main"));
        let theirs = f.theirs_name.expect("named");
        assert!(theirs.ends_with(" Shout two"), "{theirs}");
        try_git(&git, &dir, &["cherry-pick", "--abort"]);

        try_git(&git, &dir, &["switch", "-q", "feature"]);
        try_git(&git, &dir, &["rebase", "main"]);
        let f = conflict(&r, &dir, "f.txt")
            .await
            .expect("read")
            .expect("conflict");
        // Rebasing feature onto main: ours is main's version, theirs feature's commit.
        assert_eq!(f.ours_name.as_deref(), Some("main"));
        assert!(f.theirs_name.expect("named").ends_with(" Shout two"));
        let t = |b: &Option<GitBlob>| b.as_ref().and_then(|b| b.text.clone());
        assert_eq!(t(&f.ours).as_deref(), Some("one\n2\nthree\n"));
        assert_eq!(t(&f.theirs).as_deref(), Some("one\nTWO\nthree\n"));
        resolve(&r, &dir, "f.txt", GitResolution::Delete)
            .await
            .expect("delete");
        assert!(!Path::new(&dir).join("f.txt").exists());
    }
}
