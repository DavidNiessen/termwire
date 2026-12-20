// SPDX-License-Identifier: GPL-3.0-or-later
//! Cloning a repository into a new folder, on this device or on a server.
//!
//! A clone talks to the remote as the other network calls do ([`super::remote`]): the same
//! transports, the user's own programs to reach it outside trusted folders, progress, questions
//! and stopping. It then writes someone else's files, so where the new folder is decides what
//! may run:
//! - In a trusted folder (on this device), git clones as in a terminal: the checkout runs the
//!   user's filters (Git LFS downloads its files) and the `post-checkout` hook.
//! - Elsewhere the repository is cloned without its files, which are checked out when none of
//!   them uses a configured filter driver. When some do, none are written (git would write a
//!   Git LFS pointer instead of the file): they show as deleted (never as deletions ready to
//!   commit) until the folder is trusted and [`git_clone_checkout`] writes them, filters
//!   running.
//!
//! Submodules are not cloned (as `git clone` does without `--recurse-submodules`).

use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::ipc::Channel;

use super::remote::{GitNetEvent, NetOp, pack_program, protocols, user_pins};
use super::{
    CmdError, CmdResult, ErrorCode, FsSource, MAX_SMALL_OUTPUT, MAX_STATUS_OUTPUT, Runner,
    Serialize, Type, check_path, filter_names, filter_overrides, git_error, nul_paths, runner,
    text,
};

/// Most paths of filtered files named in a [`GitCloneResult`].
const MAX_FILTERED_NAMED: usize = 20;

/// The longest folder name taken.
const MAX_NAME: usize = 255;

/// What a clone did.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCloneResult {
    /// The new repository's folder.
    pub root: String,
    /// The files were written. `false`: some use a filter driver (such as Git LFS) that runs
    /// only in trusted folders, and none were written (see [`git_clone_checkout`]).
    pub checked_out: bool,
    /// How many files use such a filter (`None`: it could not be told which; see
    /// [`filtered_files`]).
    pub filtered: Option<u32>,
    /// Some of them, to name.
    pub filtered_paths: Vec<String>,
}

/// Checks the name of the folder to clone into: one folder name, portable to every system.
pub(crate) fn check_folder_name(name: &str) -> CmdResult<()> {
    let bad = name.is_empty()
        || name.len() > MAX_NAME
        || name == "."
        || name == ".."
        || name.ends_with(['.', ' '])
        || name.starts_with(' ')
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        });
    if bad {
        return Err(CmdError::invalid(
            "a folder name cannot be empty, end in a dot or have / \\ : * ? \" < > |",
        ));
    }
    Ok(())
}

/// The folder `name` in folder `parent`, written as the system there writes paths (`/` on
/// servers; on this device, `\` on Windows).
pub(crate) fn join_folder(parent: &str, name: &str, local_windows: bool) -> String {
    let sep = if local_windows { '\\' } else { '/' };
    let base = parent.trim_end_matches(|c| c == '/' || (local_windows && c == '\\'));
    if base.is_empty() {
        // The root folder.
        return format!("{}{name}", &parent[..1]);
    }
    format!("{base}{sep}{name}")
}

/// Whether `name` can go in the pathspec magic `:(attr:filter=<name>)` as it is.
fn plain_filter_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+'))
}

/// The files of the index of the repository at `root` whose attributes name one of the filter
/// drivers `filters`: how many (`None` when a driver's name cannot be looked for: then any file
/// might) and the first [`MAX_FILTERED_NAMED`].
async fn filtered_files(
    r: &Runner,
    root: &str,
    filters: &[String],
) -> CmdResult<(Option<u32>, Vec<String>)> {
    if filters.is_empty() {
        return Ok((Some(0), Vec::new()));
    }
    if !filters.iter().all(|f| plain_filter_name(f)) {
        return Ok((None, Vec::new()));
    }
    let specs: Vec<String> = filters
        .iter()
        .map(|f| format!(":(attr:filter={f})"))
        .collect();
    let mut args = vec!["-C", root, "ls-files", "-z", "--"];
    args.extend(specs.iter().map(String::as_str));
    // Pathspec magic: not with `--literal-pathspecs`.
    let out = r.run_without_paths(&[], &args, MAX_STATUS_OUTPUT).await?;
    if !out.ok() {
        return Err(git_error("ls-files", &out));
    }
    let paths: Vec<String> = nul_paths(&out.stdout).collect();
    if out.cut {
        return Ok((None, paths.into_iter().take(MAX_FILTERED_NAMED).collect()));
    }
    let count = u32::try_from(paths.len()).unwrap_or(u32::MAX);
    Ok((
        Some(count),
        paths.into_iter().take(MAX_FILTERED_NAMED).collect(),
    ))
}

/// `-c` options for writing the files of a new clone: no automatic maintenance, no submodules.
fn checkout_overrides(mut extra: Vec<String>) -> Vec<String> {
    for o in [
        "gc.auto=0",
        "maintenance.auto=false",
        "submodule.recurse=false",
    ] {
        extra.push("-c".to_owned());
        extra.push(o.to_owned());
    }
    extra
}

/// Whether the repository at `root` has a commit checked out (an empty repository has none).
async fn has_head(r: &Runner, root: &str) -> CmdResult<bool> {
    let out = r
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
        .await?;
    Ok(out.ok())
}

/// Writes the files of the new clone at `root`, which has none yet, unless some use one of the
/// configured filter drivers (outside trusted folders those are off).
async fn check_out_new(r: &Runner, root: &str, dest_name: &str) -> CmdResult<GitCloneResult> {
    let done =
        |checked_out: bool, filtered: Option<u32>, filtered_paths: Vec<String>| GitCloneResult {
            root: root.to_owned(),
            checked_out,
            filtered,
            filtered_paths,
        };
    if !has_head(r, root).await? {
        return Ok(done(true, Some(0), Vec::new()));
    }
    // The index of HEAD's files, to read their attributes (the files are not there yet).
    read_tree(r, root, &[], &["HEAD"]).await?;
    let config = r
        .git(
            &[],
            &["-C", root, "config", "-z", "--get-regexp", r"^filter\."],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    let filters = filter_names(&config.stdout);
    let (count, paths) = filtered_files(r, root, &filters).await?;
    if count != Some(0) {
        // The index stays HEAD's: the files not written show as deleted, not as deletions
        // ready to commit.
        return Ok(done(false, count, paths));
    }
    let extra = checkout_overrides(filter_overrides(&filters)?);
    if let Err(e) = write_files(r, root, &extra, None).await {
        return Err(CmdError::new(
            ErrorCode::Internal,
            format!(
                "{dest_name} was cloned, but its files could not be written: {}",
                e.message
            ),
        ));
    }
    Ok(done(true, Some(0), Vec::new()))
}

/// Runs `git read-tree <args>` in the repository at `root`.
async fn read_tree(r: &Runner, root: &str, extra: &[String], args: &[&str]) -> CmdResult<()> {
    let mut all = vec!["-C", root, "read-tree"];
    all.extend_from_slice(args);
    let out = r.run(extra, &all, MAX_SMALL_OUTPUT, None, true).await?;
    if !out.ok() {
        return Err(git_error("read-tree", &out));
    }
    Ok(())
}

/// Writes HEAD's files into the repository at `root`, whose index is HEAD's and whose files are
/// not there, as git clone writes them: from an empty index, the index of HEAD with the files
/// updated from it (attributes read as a checkout reads them). A file that is there already is
/// never overwritten: git stops instead, and the index is HEAD's again. With `op`, as that
/// network operation (filters such as Git LFS download).
async fn write_files(
    r: &Runner,
    root: &str,
    extra: &[String],
    op: Option<&mut NetOp>,
) -> CmdResult<()> {
    read_tree(r, root, &[], &["--empty"]).await?;
    let written = match op {
        Some(op) => r
            .network(op, extra, &["-C", root, "read-tree", "-m", "-u", "HEAD"])
            .await
            .and_then(|out| {
                if out.ok() {
                    Ok(())
                } else {
                    Err(git_error("read-tree", &out))
                }
            }),
        None => read_tree(r, root, extra, &["-m", "-u", "HEAD"]).await,
    };
    if written.is_err() {
        // Never an empty index: every file would be a deletion ready to commit.
        read_tree(r, root, &[], &["HEAD"]).await?;
    }
    written
}

/// Whether the index of the repository at `root` is HEAD's.
async fn index_is_head(r: &Runner, root: &str) -> CmdResult<bool> {
    let out = r
        .git(
            &[],
            &[
                "-C",
                root,
                "diff-index",
                "--cached",
                "--quiet",
                "HEAD",
                "--",
            ],
            MAX_SMALL_OUTPUT,
        )
        .await?;
    Ok(out.ok())
}

/// Clones the repository at `url` into the new folder `dest` (in folder `parent`). `created`:
/// `dest` is on this device and did not exist, so what a stopped clone left of it is removed
/// (git does that itself when it can, but not when it is killed).
async fn clone(
    r: &Runner,
    url: &str,
    parent: &str,
    dest: &str,
    name: &str,
    created: bool,
    op: &mut NetOp,
) -> CmdResult<GitCloneResult> {
    let mut extra = protocols(r.trusted());
    if !r.trusted() {
        extra.extend(user_pins(r, parent).await?);
    }
    let mut args = vec!["-C", parent, "clone", "--progress"];
    if !r.trusted() {
        args.push("--no-checkout");
    }
    args.extend(pack_program(r, false));
    args.extend(["--", url, dest]);
    let out = match r.network(op, &extra, &args).await {
        Ok(out) => out,
        Err(e) => {
            if created && matches!(e.code, ErrorCode::Cancelled | ErrorCode::Timeout) {
                remove_partial(Path::new(dest)).await;
            }
            return Err(e);
        }
    };
    if !out.ok() {
        let said = text(&out.stderr);
        if said.contains("already exists and is not an empty directory") {
            return Err(CmdError::new(
                ErrorCode::Conflict,
                format!("there is already a folder named “{name}” here"),
            ));
        }
        return Err(git_error("clone", &out));
    }
    if r.trusted() {
        return Ok(GitCloneResult {
            root: dest.to_owned(),
            checked_out: true,
            filtered: Some(0),
            filtered_paths: Vec::new(),
        });
    }
    check_out_new(r, dest, name).await
}

/// Removes the folder a stopped clone left. Processes git started may still hold files open for
/// a moment after being ended (Windows), so this tries a few times.
async fn remove_partial(dest: &Path) {
    for _ in 0..5 {
        match tokio::fs::remove_dir_all(dest).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            _ => return,
        }
    }
}

/// Writes the files of a clone that [`git_clone`] left without them, now that its folder is
/// trusted: filters (Git LFS) run, and may download.
async fn checkout_trusted(r: &Runner, root: &str, op: &mut NetOp) -> CmdResult<()> {
    if !r.trusted() {
        return Err(CmdError::new(
            ErrorCode::Unsupported,
            "the folder is not trusted: its git filters do not run",
        ));
    }
    if !has_head(r, root).await? {
        return Ok(());
    }
    if !index_is_head(r, root).await? {
        return Err(CmdError::new(
            ErrorCode::Conflict,
            "the repository has staged changes: write its files in a terminal",
        ));
    }
    write_files(r, root, &checkout_overrides(Vec::new()), Some(op)).await
}

/// Clones the repository at `url` into a new folder `name` in folder `parent` on `source`, as
/// operation `op` (see the module documentation).
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn git_clone(
    app: tauri::AppHandle,
    source: FsSource,
    url: String,
    parent: String,
    name: String,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<GitCloneResult> {
    let url = url.trim().to_owned();
    super::remote::check_remote_url(&url)?;
    check_path(&parent)?;
    check_folder_name(&name)?;
    let local = matches!(source, FsSource::Local);
    let windows = local && cfg!(windows);
    // The new folder as the caller spells it: what it is called from now on.
    let given = join_folder(&parent, &name, windows);
    let (parent, dest) = if local {
        let found = dunce::canonicalize(&parent)
            .map_err(|_| CmdError::not_found(format!("there is no folder {parent}")))?;
        if !found.is_dir() {
            return Err(CmdError::invalid(format!("{parent} is not a folder")));
        }
        let found = found.to_string_lossy().into_owned();
        let dest = join_folder(&found, &name, windows);
        if PathBuf::from(&dest).symlink_metadata().is_ok() {
            return Err(CmdError::new(
                ErrorCode::Conflict,
                format!("there is already a folder named “{name}” here"),
            ));
        }
        (found, dest)
    } else {
        (parent, given.clone())
    };
    let r = runner(&app, &source)
        .await?
        .ok_or_else(|| CmdError::new(ErrorCode::Unsupported, "git is not available here"))?;
    // The folder does not exist yet, so a trusted folder's symlinks cannot be resolved: it is
    // trusted when either spelling is.
    let r = match r.for_repo(&app, &dest) {
        Runner::Local(git) if crate::trust::is_trusted(&app, Path::new(&given)) => {
            Runner::Trusted(git)
        }
        other => other,
    };
    let mut op = NetOp::start(&app, &op, &dest, events, true)?;
    let mut res = clone(&r, &url, &parent, &dest, &name, local, &mut op).await?;
    res.root = given;
    Ok(res)
}

/// Writes the files of the clone at `root` that [`git_clone`] left without them (its folder
/// was not trusted), once the folder is trusted, as operation `op`.
#[tauri::command]
#[specta::specta]
pub async fn git_clone_checkout(
    app: tauri::AppHandle,
    source: FsSource,
    root: String,
    op: String,
    events: Channel<GitNetEvent>,
) -> CmdResult<()> {
    check_path(&root)?;
    let r = super::need_runner(&app, &source, &root).await?;
    let mut op = NetOp::start(&app, &op, &root, events, true)?;
    checkout_trusted(&r, &root, &mut op).await
}

#[cfg(test)]
mod tests {
    use super::super::find_git;
    use super::super::remote::detached;
    use super::super::tests::setup;
    use super::*;

    #[test]
    fn checks_folder_names() {
        for ok in ["site", "my repo", "a.b", "-dash", "ünïcode"] {
            assert!(check_folder_name(ok).is_ok(), "{ok}");
        }
        for bad in [
            "", ".", "..", "a/b", "a\\b", "x.", " x", "a:b", "a\nb", "a|b",
        ] {
            assert!(check_folder_name(bad).is_err(), "{bad:?}");
        }
        assert!(check_folder_name(&"x".repeat(256)).is_err());
    }

    #[test]
    fn joins_folders() {
        assert_eq!(join_folder("/home/me", "site", false), "/home/me/site");
        assert_eq!(join_folder("/home/me/", "site", false), "/home/me/site");
        assert_eq!(join_folder("/", "site", false), "/site");
        assert_eq!(join_folder("C:\\code\\", "site", true), "C:\\code\\site");
        assert_eq!(join_folder("C:\\code", "site", true), "C:\\code\\site");
    }

    #[test]
    fn looks_for_plain_filter_names() {
        assert!(plain_filter_name("lfs"));
        assert!(plain_filter_name("git-crypt"));
        assert!(!plain_filter_name("a)b"));
        assert!(!plain_filter_name("a b"));
        assert!(!plain_filter_name(""));
    }

    /// A bare repository with `a.txt`, and `big.bin` that uses filter `mark` when `filtered`.
    /// Its files check out as committed everywhere (Windows' git converts text to CRLF with
    /// `core.autocrlf`, and the clone is made with the machine's settings).
    fn origin(git: &Path, tmp: &Path, filtered: bool) -> String {
        let work = tmp.join("work");
        std::fs::create_dir_all(&work).expect("mkdir");
        setup(git, &work, &["init", "-q", "-b", "main"]);
        setup(git, &work, &["config", "user.name", "t"]);
        setup(git, &work, &["config", "user.email", "t@example.com"]);
        setup(git, &work, &["config", "commit.gpgsign", "false"]);
        std::fs::write(work.join("a.txt"), "hello\n").expect("write");
        std::fs::write(work.join("big.bin"), "pointer\n").expect("write");
        let filter = if filtered { "*.bin filter=mark\n" } else { "" };
        std::fs::write(work.join(".gitattributes"), format!("* -text\n{filter}")).expect("write");
        setup(git, &work, &["add", "."]);
        setup(git, &work, &["commit", "-q", "-m", "first"]);
        setup(git, tmp, &["clone", "-q", "--bare", "work", "origin.git"]);
        tmp.join("origin.git").to_string_lossy().into_owned()
    }

    #[tokio::test]
    async fn a_stopped_clone_leaves_no_folder() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let url = format!(
            "file://{}",
            origin(&git, tmp.path(), false).replace('\\', "/")
        );
        let parent = tmp.path().to_string_lossy().into_owned();
        let dest = join_folder(&parent, "copy", cfg!(windows));
        // What git had made of the folder when it was stopped.
        std::fs::create_dir_all(&dest).expect("mkdir");
        let (mut op, stop, _) = detached();
        stop.send(true).expect("stop");
        let e = clone(
            &Runner::Local(git),
            &url,
            &parent,
            &dest,
            "copy",
            true,
            &mut op,
        )
        .await
        .expect_err("stopped");
        assert_eq!(e.code, ErrorCode::Cancelled);
        assert!(!Path::new(&dest).exists());
    }

    #[tokio::test]
    async fn clones_and_checks_out_unfiltered_repositories() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        // Over a transport (not a copy on disk), as from a server.
        let url = format!(
            "file://{}",
            origin(&git, tmp.path(), false).replace('\\', "/")
        );
        let parent = tmp.path().to_string_lossy().into_owned();
        let dest = join_folder(&parent, "copy", cfg!(windows));
        let r = Runner::Local(git.clone());
        let (mut op, _stop, events) = detached();
        let res = clone(&r, &url, &parent, &dest, "copy", true, &mut op)
            .await
            .expect("clone");
        assert!(res.checked_out);
        assert_eq!(res.root, dest);
        assert_eq!(
            std::fs::read_to_string(Path::new(&dest).join("a.txt")).expect("a.txt"),
            "hello\n"
        );
        // Nothing shows as changed: the index knows the files it wrote.
        let st = super::super::status(&r, &dest)
            .await
            .expect("status")
            .expect("repo");
        assert!(st.files.is_empty(), "{:?}", st.files);
        assert!(!events.lock().is_empty(), "progress was sent");

        // Into a folder that is there already: a conflict, and nothing changes.
        let (mut op, _stop, _) = detached();
        std::fs::write(Path::new(&dest).join("mine.txt"), "x").expect("write");
        let e = clone(&r, &url, &parent, &dest, "copy", false, &mut op)
            .await
            .expect_err("exists");
        assert_eq!(e.code, ErrorCode::Conflict);
        assert!(Path::new(&dest).join("mine.txt").exists());
    }

    #[tokio::test]
    async fn leaves_filtered_files_until_the_folder_is_trusted() {
        let Some(git) = find_git() else {
            eprintln!("git is not installed: skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        origin(&git, tmp.path(), true);
        // A clone without its files, as `clone` leaves it outside trusted folders, with a
        // filter driver configured (as `git lfs install` does, globally) that marks what it
        // smudged. (Not `lfs`: the system's configuration may set it up with `process`.)
        setup(
            &git,
            tmp.path(),
            &["clone", "-q", "--no-checkout", "origin.git", "copy"],
        );
        let copy = tmp.path().join("copy");
        let marker = tmp.path().join("smudged");
        setup(
            &git,
            &copy,
            &[
                "config",
                "filter.mark.smudge",
                &format!("touch '{}' && cat", marker.display()),
            ],
        );
        setup(&git, &copy, &["config", "filter.mark.clean", "cat"]);
        setup(&git, &copy, &["config", "filter.mark.required", "true"]);
        let dest = copy.to_string_lossy().into_owned();

        let r = Runner::Local(git.clone());
        let res = check_out_new(&r, &dest, "copy").await.expect("checkout");
        assert!(!res.checked_out);
        assert_eq!(res.filtered, Some(1));
        assert_eq!(res.filtered_paths, vec!["big.bin".to_owned()]);
        assert!(!copy.join("a.txt").exists(), "nothing was written");
        assert!(!marker.exists(), "the filter did not run");
        // The files show as deleted, not as deletions ready to commit.
        let st = super::super::status(&r, &dest)
            .await
            .expect("status")
            .expect("repo");
        assert_eq!(st.files.len(), 3, "{:?}", st.files);
        assert!(
            st.files
                .iter()
                .all(|f| f.unstaged.is_some() && f.staged.is_none()),
            "{:?}",
            st.files
        );

        // Not trusted: refused.
        let (mut op, _stop, _) = detached();
        let e = checkout_trusted(&r, &dest, &mut op)
            .await
            .expect_err("untrusted");
        assert_eq!(e.code, ErrorCode::Unsupported);

        // Trusted: written, the filter running, and nothing shows as changed.
        let trusted = Runner::Trusted(git);
        let (mut op, _stop, _) = detached();
        checkout_trusted(&trusted, &dest, &mut op)
            .await
            .expect("trusted checkout");
        assert!(copy.join("a.txt").exists());
        assert!(marker.exists(), "the filter ran");
        let st = super::super::status(&trusted, &dest)
            .await
            .expect("status")
            .expect("repo");
        assert!(st.files.is_empty(), "{:?}", st.files);
    }

    #[tokio::test]
    async fn clones_empty_repositories() {
        let Some(git) = find_git() else {
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(tmp.path().join("empty.git")).expect("mkdir");
        setup(
            &git,
            &tmp.path().join("empty.git"),
            &["init", "-q", "--bare"],
        );
        let parent = tmp.path().to_string_lossy().into_owned();
        let dest = join_folder(&parent, "e", cfg!(windows));
        let (mut op, _stop, _) = detached();
        let url = tmp.path().join("empty.git").to_string_lossy().into_owned();
        let res = clone(
            &Runner::Local(git),
            &url,
            &parent,
            &dest,
            "e",
            true,
            &mut op,
        )
        .await
        .expect("clone");
        assert!(res.checked_out);
    }
}
