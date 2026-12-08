// SPDX-License-Identifier: GPL-3.0-or-later
//! Tags: listing the tags of a repository ([`git_tags`]), creating a lightweight or annotated
//! tag ([`git_tag_create`]), deleting one ([`git_tag_delete`]), and pushing tags to a remote or
//! deleting one there ([`git_tag_push`], [`git_tag_delete_remote`]).
//!
//! Names are checked before they reach git (never an option, never a revision expression, only
//! names git allows for refs). An annotated tag's message goes to git on its input; it is signed
//! when the user's configuration says so (`tag.gpgSign`), with the signing programs from the
//! user's own configuration outside trusted folders, as commits are. Pushing keeps the rules of
//! [`super::remote`].

use serde::Serialize;
use specta::Type;
use tauri::ipc::Channel;

use super::remote::{
    GitNetEvent, NetOp, need_remote, network_config, pack_program, refuse_skipped_pre_push,
};
use super::{
    CmdError, CmdResult, ErrorCode, FsSource, MAX_HISTORY_OUTPUT, MAX_SMALL_OUTPUT, Runner,
    check_branch_name, check_path, check_start_point, commit_error, commit_overrides, git_error,
    is_hex, need_runner, repo_config, text,
};

/// Most tags listed (the most recently made).
const MAX_TAGS: usize = 2_000;
/// Longest tag message.
const MAX_TAG_MESSAGE: usize = 64 * 1024;

/// A tag of a repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitTag {
    /// Its name (`v1.2.0`), without `refs/tags/`.
    pub name: String,
    /// The commit it points at (full hash; for an annotated tag, the commit it was made for).
    pub commit: String,
    /// An annotated tag (with a message, a tagger and a date of its own).
    pub annotated: bool,
    /// An annotated tag's message (its first paragraph).
    pub message: Option<String>,
    /// When it was made (the tagger's date; for a lightweight tag, its commit's), seconds since
    /// 1970.
    pub time: u32,
}

/// The tags of a repository, the most recently made first.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitTags {
    pub tags: Vec<GitTag>,
    /// There were more than [`MAX_TAGS`].
    pub truncated: bool,
}

/// The format [`parse_tags`] reads: fields split by U+001F, tags ended by U+001E.
const TAG_FORMAT: &str = "--format=%(refname)%1f%(objecttype)%1f%(objectname)%1f\
                          %(*objecttype)%1f%(*objectname)%1f%(creatordate:unix)%1f\
                          %(contents:subject)%1e";

/// Parses `git for-each-ref` output in [`TAG_FORMAT`].
fn parse_tags(out: &str) -> Vec<GitTag> {
    out.split('\u{1e}')
        .filter_map(|entry| {
            let mut f = entry.trim_start_matches('\n').split('\u{1f}');
            let name = f.next()?.strip_prefix("refs/tags/")?.to_owned();
            let kind = f.next()?;
            let object = f.next()?;
            let peeled_kind = f.next()?;
            let peeled = f.next()?;
            let time = f.next()?.trim().parse().unwrap_or(0);
            let subject = f.next().unwrap_or_default().trim();
            let annotated = kind == "tag";
            let (commit, points_at) = if annotated {
                (peeled, peeled_kind)
            } else {
                (object, kind)
            };
            // A tag of a tree or blob (rare) points at no commit: left out.
            if points_at != "commit" || !is_hex(commit) {
                return None;
            }
            Some(GitTag {
                name,
                commit: commit.to_owned(),
                annotated,
                message: (annotated && !subject.is_empty()).then(|| subject.to_owned()),
                time,
            })
        })
        .collect()
}

/// The tags of the repository at `root`, the most recently made first.
pub(crate) async fn list(r: &Runner, root: &str) -> CmdResult<GitTags> {
    let count = format!("--count={}", MAX_TAGS + 1);
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "for-each-ref",
                "--sort=-creatordate",
                &count,
                TAG_FORMAT,
                "refs/tags",
            ],
            MAX_HISTORY_OUTPUT,
        )
        .await?;
    if !out.ok() && !out.cut {
        return Err(git_error("for-each-ref", &out));
    }
    let mut tags = parse_tags(&text(&out.stdout));
    if out.cut {
        // The last one may be cut off.
        tags.pop();
    }
    let truncated = out.cut || tags.len() > MAX_TAGS;
    tags.truncate(MAX_TAGS);
    Ok(GitTags { tags, truncated })
}

/// Checks the name of a tag before it goes on a git command line (the rules of branch names:
/// never an option, nothing git would read as a revision expression).
fn check_tag_name(name: &str) -> CmdResult<()> {
    check_branch_name(name)
        .map_err(|_| CmdError::invalid(format!("“{name}” is not a valid tag name")))
}

/// Checks what a new tag points at: `HEAD`, a commit's hash or a branch's full name.
fn check_target(target: &str) -> CmdResult<()> {
    if (7..=64).contains(&target.len()) && is_hex(target) {
        return Ok(());
    }
    check_start_point(target)
}

/// Creates tag `name` at `target` in the repository at `root`: annotated with `message` when
/// there is one, else lightweight. Never over an existing tag.
pub(crate) async fn create(
    r: &Runner,
    root: &str,
    name: &str,
    target: &str,
    message: &str,
) -> CmdResult<()> {
    check_tag_name(name)?;
    check_target(target)?;
    let message = message.trim();
    if message.len() > MAX_TAG_MESSAGE || message.contains('\0') {
        return Err(CmdError::invalid("invalid tag message"));
    }
    let full = format!("refs/tags/{name}");
    let ok = r
        .git(
            &[],
            &["-C", root, "check-ref-format", &full],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    if !ok.ok() {
        return Err(CmdError::invalid(format!(
            "“{name}” is not a valid tag name"
        )));
    }
    let extra = commit_overrides(r, root, "false").await?;
    // `git tag` has no `--` before its names: both are checked (never an option).
    let out = if message.is_empty() {
        r.git(&extra, &["-C", root, "tag", name, target], MAX_SMALL_OUTPUT)
            .await?
    } else {
        r.run(
            &extra,
            &["-C", root, "tag", "-a", "-F", "-", name, target],
            MAX_SMALL_OUTPUT,
            Some(message),
            true,
        )
        .await?
    };
    if out.ok() {
        return Ok(());
    }
    let err = text(&out.stderr);
    if err.contains("already exists") {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            format!("there is a tag named “{name}” already"),
        ));
    }
    if err.contains("sign") || err.contains("gpg") {
        return Err(commit_error(&out, r.trusted()));
    }
    Err(git_error("tag", &out))
}

/// Deletes tag `name` of the repository at `root` (here only, not on remotes).
pub(crate) async fn delete(r: &Runner, root: &str, name: &str) -> CmdResult<()> {
    check_tag_name(name)?;
    let out = r
        .git(&[], &["-C", root, "tag", "-d", name], MAX_SMALL_OUTPUT)
        .await?;
    if out.ok() {
        return Ok(());
    }
    if text(&out.stderr).contains("not found") {
        return Err(CmdError::not_found(format!("there is no tag “{name}”")));
    }
    Err(git_error("tag", &out))
}

/// Pushes tag `name` (all tags without one) of the repository at `root` to `remote`, as
/// operation `op`. A tag the remote has already with another commit fails with code
/// `conflict`.
pub(super) async fn push(
    r: &Runner,
    root: &str,
    remote: &str,
    name: Option<&str>,
    op: &mut NetOp,
) -> CmdResult<()> {
    if let Some(name) = name {
        check_tag_name(name)?;
    }
    need_remote(r, root, remote).await?;
    // Refuses `hook.*` configuration outside trusted folders.
    repo_config(r, root).await?;
    refuse_skipped_pre_push(r, root).await?;
    let extra = network_config(r, root).await?;
    let refspec = name.map(|n| format!("refs/tags/{n}:refs/tags/{n}"));
    let mut args = vec!["-C", root, "push", "--progress"];
    args.extend(pack_program(r, true));
    match &refspec {
        Some(spec) => args.extend(["--", remote, spec.as_str()]),
        None => args.extend(["--tags", "--", remote]),
    }
    let out = r.network(op, &extra, &args).await?;
    if out.ok() {
        return Ok(());
    }
    let err = text(&out.stderr);
    if err.contains("[rejected]") && err.contains("already exists") {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            match name {
                Some(n) => format!("{remote} has a tag named “{n}” already, at another commit"),
                None => format!("{remote} has some of these tags already, at other commits"),
            },
        ));
    }
    Err(git_error("push", &out))
}

/// Deletes tag `name` on `remote` (`git push <remote> --delete refs/tags/<name>`), as
/// operation `op`. The tag here stays.
pub(super) async fn delete_remote(
    r: &Runner,
    root: &str,
    remote: &str,
    name: &str,
    op: &mut NetOp,
) -> CmdResult<()> {
    check_tag_name(name)?;
    need_remote(r, root, remote).await?;
    repo_config(r, root).await?;
    refuse_skipped_pre_push(r, root).await?;
    let extra = network_config(r, root).await?;
    let target = format!("refs/tags/{name}");
    let mut args = vec!["-C", root, "push", "--progress"];
    args.extend(pack_program(r, true));
    args.extend(["--delete", "--", remote, target.as_str()]);
    let out = r.network(op, &extra, &args).await?;
    if out.ok() {
        return Ok(());
    }
    Err(git_error("push", &out))
}

/// The tags of the repository at `root`, the most recently made first.
#[tauri::command]
#[specta::specta]
pub async fn git_tags(app: tauri::AppHandle, source: FsSource, root: String) -> CmdResult<GitTags> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    list(&r, &root).await
}

/// Creates tag `name` at `target` (`HEAD`, a commit's hash or a branch's full name) in the
/// repository at `root`: annotated with `message` when there is one, else lightweight.
#[tauri::command]
#[specta::specta]
pub async fn git_tag_create(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    name: String,
    target: String,
    message: String,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    create(&r, &root, &name, &target, &message).await
}

/// Deletes tag `name` of the repository at `root` (not on its remotes).
#[tauri::command]
#[specta::specta]
pub async fn git_tag_delete(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    name: String,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    delete(&r, &root, &name).await
}

/// Pushes tag `name` (every tag when `None`) of the repository at `root` to `remote`, as
/// operation `op`.
#[tauri::command]
#[specta::specta]
pub async fn git_tag_push(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    remote: String,
    name: Option<String>,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    push(&r, &root, &remote, name.as_deref(), &mut op).await
}

/// Deletes tag `name` on `remote` of the repository at `root`, as operation `op`.
#[tauri::command]
#[specta::specta]
pub async fn git_tag_delete_remote(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    remote: String,
    name: String,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    delete_remote(&r, &root, &remote, &name, &mut op).await
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::remote::detached;
    use super::super::tests::setup;
    use super::*;
    use std::path::Path;

    #[test]
    fn parses_tags() {
        let c = "c".repeat(40);
        let t = "a".repeat(40);
        let out = format!(
            "refs/tags/v2\u{1f}tag\u{1f}{t}\u{1f}commit\u{1f}{c}\u{1f}1700000100\u{1f}Release 2\u{1e}\n\
             refs/tags/v1\u{1f}commit\u{1f}{c}\u{1f}\u{1f}\u{1f}1700000000\u{1f}first commit\u{1e}\n\
             refs/tags/tree\u{1f}tree\u{1f}{c}\u{1f}\u{1f}\u{1f}1\u{1f}\u{1e}\n\
             refs/tags/tt\u{1f}tag\u{1f}{t}\u{1f}tree\u{1f}{c}\u{1f}1\u{1f}x\u{1e}\n"
        );
        assert_eq!(
            parse_tags(&out),
            vec![
                GitTag {
                    name: "v2".into(),
                    commit: c.clone(),
                    annotated: true,
                    message: Some("Release 2".into()),
                    time: 1_700_000_100,
                },
                GitTag {
                    name: "v1".into(),
                    commit: c.clone(),
                    annotated: false,
                    message: None,
                    time: 1_700_000_000,
                },
            ]
        );
        assert!(check_tag_name("v1.0").is_ok());
        for bad in ["-d", "a..b", "x^", "HEAD", "a b", ""] {
            assert!(check_tag_name(bad).is_err(), "{bad}");
        }
        assert!(check_target("HEAD").is_ok());
        assert!(check_target(&c).is_ok());
        assert!(check_target("refs/heads/main").is_ok());
        assert!(check_target("--all").is_err());
        assert!(check_target("main~1").is_err());
    }

    fn repo(git: &Path) -> (tempfile::TempDir, String) {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("work");
        std::fs::create_dir(&dir).expect("dir");
        setup(git, &dir, &["init", "-q", "-b", "main"]);
        setup(git, &dir, &["config", "user.name", "t"]);
        setup(git, &dir, &["config", "user.email", "t@example.com"]);
        setup(git, &dir, &["config", "commit.gpgsign", "false"]);
        setup(git, &dir, &["config", "tag.gpgsign", "false"]);
        // Line endings as written: Windows' git converts to CRLF on checkout (`core.autocrlf`).
        setup(git, &dir, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.join("f.txt"), "one\n").expect("write");
        setup(git, &dir, &["add", "."]);
        setup(git, &dir, &["commit", "-q", "-m", "first"]);
        let path = dir.to_string_lossy().into_owned();
        (tmp, path)
    }

    #[tokio::test]
    async fn creates_lists_and_deletes_tags() {
        let Some(git) = find_git() else {
            return;
        };
        let (_tmp, dir) = repo(&git);
        let r = Runner::Local(git.clone());
        assert!(list(&r, &dir).await.expect("none").tags.is_empty());
        create(&r, &dir, "v1", "HEAD", "")
            .await
            .expect("lightweight");
        create(&r, &dir, "v2", "refs/heads/main", "Release 2\n\nNotes")
            .await
            .expect("annotated");
        let e = create(&r, &dir, "v1", "HEAD", "")
            .await
            .expect_err("exists");
        assert_eq!(e.code, ErrorCode::Conflict);
        assert!(create(&r, &dir, "-f", "HEAD", "").await.is_err());
        let tags = list(&r, &dir).await.expect("list").tags;
        assert_eq!(tags.len(), 2);
        let v1 = tags.iter().find(|t| t.name == "v1").expect("v1");
        let v2 = tags.iter().find(|t| t.name == "v2").expect("v2");
        assert!(!v1.annotated && v1.message.is_none());
        assert!(v2.annotated);
        assert_eq!(v2.message.as_deref(), Some("Release 2"));
        assert_eq!(v1.commit, v2.commit);
        // At an older commit, by its hash.
        std::fs::write(Path::new(&dir).join("f.txt"), "two\n").expect("write");
        setup(&git, Path::new(&dir), &["commit", "-q", "-am", "second"]);
        create(&r, &dir, "old", &v1.commit, "")
            .await
            .expect("at a hash");

        delete(&r, &dir, "v1").await.expect("delete");
        let e = delete(&r, &dir, "v1").await.expect_err("gone");
        assert_eq!(e.code, ErrorCode::NotFound);
        assert_eq!(list(&r, &dir).await.expect("list").tags.len(), 2);
    }

    #[tokio::test]
    async fn pushes_and_deletes_tags_on_a_remote() {
        let Some(git) = find_git() else {
            return;
        };
        let (tmp, dir) = repo(&git);
        let bare = tmp.path().join("origin.git");
        setup(&git, tmp.path(), &["init", "-q", "--bare", "origin.git"]);
        let url = bare.to_string_lossy().into_owned();
        setup(&git, Path::new(&dir), &["remote", "add", "origin", &url]);
        let r = Runner::Local(git.clone());
        let remote_tags = || {
            let out = std::process::Command::new(&git)
                .args(["-C", &url, "tag", "--list"])
                .output()
                .expect("git");
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        create(&r, &dir, "v1", "HEAD", "").await.expect("v1");
        create(&r, &dir, "v2", "HEAD", "Two").await.expect("v2");

        let (mut op, _stop, _events) = detached();
        push(&r, &dir, "origin", Some("v1"), &mut op)
            .await
            .expect("push one");
        assert_eq!(remote_tags(), "v1\n");
        let (mut op, _stop, _events) = detached();
        push(&r, &dir, "origin", None, &mut op)
            .await
            .expect("push all");
        assert_eq!(remote_tags(), "v1\nv2\n");

        // The remote's v1 is at another commit than ours: refused.
        delete(&r, &dir, "v1").await.expect("delete here");
        std::fs::write(Path::new(&dir).join("f.txt"), "two\n").expect("write");
        setup(&git, Path::new(&dir), &["commit", "-q", "-am", "second"]);
        create(&r, &dir, "v1", "HEAD", "").await.expect("again");
        let (mut op, _stop, _events) = detached();
        let e = push(&r, &dir, "origin", Some("v1"), &mut op)
            .await
            .expect_err("rejected");
        assert_eq!(e.code, ErrorCode::Conflict);

        let (mut op, _stop, _events) = detached();
        delete_remote(&r, &dir, "origin", "v1", &mut op)
            .await
            .expect("delete there");
        assert_eq!(remote_tags(), "v2\n");
        let (mut op, _stop, _events) = detached();
        assert!(
            push(&r, &dir, "nowhere", Some("v2"), &mut op)
                .await
                .is_err()
        );
    }
}
