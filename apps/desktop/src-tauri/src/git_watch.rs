// SPDX-License-Identifier: GPL-3.0-or-later
//! Watching repositories on this device for what changes them outside Termwire's own git
//! commands: a commit, checkout, stash, tag or fetch in a terminal, files written by another
//! program. The git panel, its history, branches, stashes and tags, and the explorer's
//! decorations then follow without a refresh.
//!
//! The UI names the roots of the repositories it shows ([`GitWatch::set`], per owner, as for
//! [`crate::fs_watch`]). Of each, Termwire watches:
//!
//! * the git directory's state: `HEAD`, the index, refs and packed refs, the config, and the
//!   markers of a merge, rebase or cherry-pick that runs (not its objects or logs);
//! * the folders of the working tree that git does not ignore (`.gitignore`, the repository's
//!   `info/exclude`, the global excludes file), at most [`MAX_DIRS`]: on Linux each folder on
//!   its own (inotify has no recursive watch, and ignored folders such as `node_modules` or
//!   `target` would use up the system's watches), elsewhere the whole tree at once, with what
//!   happens in ignored folders left out. A folder that appears or goes away, and a changed
//!   `.gitignore`, make Termwire look through the tree again.
//!
//! Reports are collected until they settle; then the UI gets [`CHANGED_EVENT`] with the root
//! (as it named it) and whether refs changed (so history, branches, tags and stashes are read
//! again) or only what `git status` shows. Status is read with optional locks off, so reading
//! it never reports a change itself.
//!
//! Only on desktop; on phones nothing is watched.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use parking_lot::Mutex;
use serde::Serialize;
use specta::Type;

/// The event the UI gets when a watched repository changed ([`GitChanged`]).
#[cfg_attr(mobile, allow(dead_code))]
pub const CHANGED_EVENT: &str = "git://changed";
/// Most repositories watched at once.
const MAX_REPOS: usize = 32;
/// Most folders of one working tree watched (more are left to the UI's polling).
#[cfg_attr(mobile, allow(dead_code))]
const MAX_DIRS: usize = 20_000;

/// What changed in a watched repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitChanged {
    /// The repository's root, as the UI named it.
    pub root: String,
    /// Refs changed (a commit, a checkout, a branch, tag or stash, a fetch, the config): more
    /// than what `git status` shows.
    pub refs: bool,
}

/// Where a repository keeps what is watched.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(mobile, allow(dead_code))]
struct Layout {
    /// The working tree (without symlinks).
    root: PathBuf,
    /// The repository's git directory: `.git`, or the one a `.git` file names (a worktree's, a
    /// submodule's).
    git_dir: PathBuf,
    /// Where refs, the config and packed refs are: the git directory, or for a worktree the
    /// main repository's.
    common_dir: PathBuf,
}

#[cfg_attr(mobile, allow(dead_code))]
impl Layout {
    /// The layout of the repository with working tree `root`; `None` when it is none.
    fn of(root: &Path) -> Option<Self> {
        let root = std::fs::canonicalize(root).ok()?;
        let dot = root.join(".git");
        let git_dir = if dot.is_dir() {
            dot
        } else {
            // `gitdir: <path>`, relative to the working tree.
            let text = std::fs::read_to_string(&dot).ok()?;
            let to = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
            std::fs::canonicalize(root.join(to)).ok()?
        };
        let common_dir = std::fs::read_to_string(git_dir.join("commondir"))
            .ok()
            .and_then(|c| std::fs::canonicalize(git_dir.join(c.trim())).ok())
            .unwrap_or_else(|| git_dir.clone());
        Some(Self {
            root,
            git_dir,
            common_dir,
        })
    }
}

/// What a report touched.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(mobile, allow(dead_code))]
struct Touched {
    /// What `git status` shows.
    status: bool,
    /// Refs (and with them the status).
    refs: bool,
    /// The working tree's folders, or what git ignores: look through the tree again.
    rescan: bool,
}

impl std::ops::BitOrAssign for Touched {
    fn bitor_assign(&mut self, o: Self) {
        self.status |= o.status;
        self.refs |= o.refs;
        self.rescan |= o.rescan;
    }
}

/// What a change of `rel` in a git directory touches.
#[cfg_attr(mobile, allow(dead_code))]
fn in_git_dir(rel: &Path) -> Touched {
    let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or("");
    // A lock is taken and renamed into place: the rename tells.
    if Path::new(name)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lock"))
    {
        return Touched::default();
    }
    let Some(Component::Normal(first)) = rel.components().next() else {
        return Touched::default();
    };
    match first.to_str().unwrap_or("") {
        "HEAD" | "ORIG_HEAD" | "FETCH_HEAD" | "packed-refs" | "refs" | "config" => Touched {
            status: true,
            refs: true,
            rescan: false,
        },
        "index" | "MERGE_HEAD" | "MERGE_MODE" | "MERGE_MSG" | "AUTO_MERGE" | "REBASE_HEAD"
        | "CHERRY_PICK_HEAD" | "REVERT_HEAD" | "rebase-merge" | "rebase-apply" | "sequencer" => {
            Touched {
                status: true,
                ..Touched::default()
            }
        }
        // What git ignores, besides `.gitignore` files.
        "info" if rel == Path::new("info/exclude") => Touched {
            status: true,
            refs: false,
            rescan: true,
        },
        // Objects, logs, hooks, other worktrees' state…
        _ => Touched::default(),
    }
}

/// What a report about `path` touches in repository `l`, whose watched working tree folders
/// are `dirs`. `structural`: an entry appeared, went away or was renamed.
#[cfg_attr(mobile, allow(dead_code))]
fn classify(l: &Layout, dirs: &HashSet<PathBuf>, path: &Path, structural: bool) -> Touched {
    for base in [&l.git_dir, &l.common_dir] {
        if let Ok(rel) = path.strip_prefix(base) {
            return in_git_dir(rel);
        }
    }
    let Ok(rel) = path.strip_prefix(&l.root) else {
        return Touched::default();
    };
    // The git directory of a repository inside (a submodule's, a nested clone's).
    if rel.components().any(|c| c.as_os_str() == ".git") {
        return Touched::default();
    }
    let known = dirs.contains(path);
    if !known && !path.parent().is_some_and(|p| dirs.contains(p)) {
        // In a folder git ignores.
        return Touched::default();
    }
    let ignore_file = path.file_name().is_some_and(|n| n == ".gitignore");
    Touched {
        status: true,
        refs: false,
        rescan: ignore_file || (structural && (known || path.is_dir())),
    }
}

/// The folders of the working tree at `root` that git does not ignore (`root` included), at
/// most `max`.
#[cfg_attr(mobile, allow(dead_code))]
fn worktree_dirs(root: &Path, max: usize) -> HashSet<PathBuf> {
    let mut out = HashSet::new();
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .parents(false)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();
    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_dir()) {
            continue;
        }
        if out.len() >= max {
            tracing::debug!(root = %root.display(), "not watching more than {max} folders");
            break;
        }
        out.insert(entry.into_path());
    }
    out
}

#[cfg(desktop)]
use backend::Running;
/// On phones nothing is watched.
#[cfg(not(desktop))]
type Running = ();

#[derive(Default)]
struct Inner {
    /// The roots each owner wants watched.
    owners: HashMap<String, HashSet<PathBuf>>,
    /// The watched repositories, by root as the UI named it.
    repos: HashMap<PathBuf, Running>,
}

/// The repositories being watched.
#[derive(Default)]
pub struct GitWatch {
    inner: Mutex<Inner>,
}

impl GitWatch {
    /// Makes `roots` the repositories owner `owner` wants watched (none: it wants nothing).
    pub fn set(&self, app: &tauri::AppHandle, owner: &str, roots: Vec<PathBuf>) {
        let roots: HashSet<PathBuf> = roots
            .into_iter()
            .filter(|r| r.is_absolute())
            .take(MAX_REPOS)
            .collect();
        let mut inner = self.inner.lock();
        if roots.is_empty() {
            inner.owners.remove(owner);
        } else {
            inner.owners.insert(owner.to_owned(), roots);
        }
        Self::update(app, &mut inner);
    }

    /// Forgets the owners whose name starts with `prefix` (a window's, after it reloaded).
    pub fn forget(&self, app: &tauri::AppHandle, prefix: &str) {
        let mut inner = self.inner.lock();
        inner.owners.retain(|k, _| !k.starts_with(prefix));
        Self::update(app, &mut inner);
    }

    /// Starts and stops watching repositories as owners want them.
    #[cfg_attr(not(desktop), allow(unused_variables))]
    fn update(app: &tauri::AppHandle, inner: &mut Inner) {
        let wanted: HashSet<PathBuf> = inner.owners.values().flatten().cloned().collect();
        inner.repos.retain(|root, _| wanted.contains(root));
        #[cfg(desktop)]
        for root in wanted {
            if inner.repos.len() >= MAX_REPOS {
                break;
            }
            if inner.repos.contains_key(&root) {
                continue;
            }
            let named = root.to_string_lossy().into_owned();
            let app = app.clone();
            let tell = move |c: GitChanged| {
                use tauri::Emitter;
                let _ = app.emit(CHANGED_EVENT, c);
            };
            // Not a repository (yet), or nothing can be watched: asked again with the next list.
            if let Some(r) = backend::start(&root, named, tell) {
                inner.repos.insert(root, r);
            }
        }
    }
}

#[cfg(desktop)]
mod backend {
    //! The watcher of the operating system for one repository, and its thread.

    use std::collections::HashSet;
    use std::path::{Path, PathBuf};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use notify::event::EventKind;
    use notify::{RecursiveMode, Watcher};

    use super::{GitChanged, Layout, MAX_DIRS, Touched, classify, worktree_dirs};

    /// What the thread of a watched repository gets.
    pub(super) enum Msg {
        Report(notify::Result<notify::Event>),
        Stop,
    }

    /// A repository being watched: its thread stops when this is dropped.
    pub(super) struct Running {
        tx: mpsc::Sender<Msg>,
    }

    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.tx.send(Msg::Stop);
        }
    }

    /// How long reports are collected after the first one (a checkout changes many files).
    const SETTLE: Duration = Duration::from_millis(200);
    /// The longest changes wait while reports keep coming.
    const MAX_WAIT: Duration = Duration::from_secs(1);
    /// The shortest time between two changes told (a build writing into the tree all along).
    const MIN_GAP: Duration = Duration::from_millis(750);
    /// inotify has no recursive watch: each folder is watched on its own.
    const PER_FOLDER: bool = cfg!(target_os = "linux");

    /// Starts watching the repository at `root` (`named` as the UI named it); `tell` hears what
    /// changed. `None` when it is no repository or the system cannot watch.
    pub(super) fn start(
        root: &Path,
        named: String,
        tell: impl Fn(GitChanged) + Send + 'static,
    ) -> Option<Running> {
        let layout = Layout::of(root)?;
        let (tx, rx) = mpsc::channel::<Msg>();
        let reports = tx.clone();
        let watcher = notify::recommended_watcher(move |e| {
            let _ = reports.send(Msg::Report(e));
        })
        .inspect_err(|e| tracing::warn!("cannot watch {}: {e}", root.display()))
        .ok()?;
        std::thread::Builder::new()
            .name("git-watch".into())
            .spawn(move || run(watcher, &layout, &rx, &named, &tell))
            .ok()?;
        Some(Running { tx })
    }

    /// Watches what is watched of `l` in `dirs` (the working tree's folders), `before` being
    /// what was watched of them before.
    fn watch(
        w: &mut notify::RecommendedWatcher,
        l: &Layout,
        dirs: &HashSet<PathBuf>,
        before: Option<&HashSet<PathBuf>>,
    ) {
        if PER_FOLDER {
            let empty = HashSet::new();
            let before = before.unwrap_or(&empty);
            for d in before.difference(dirs) {
                let _ = w.unwatch(d);
            }
            for d in dirs.difference(before) {
                let _ = w.watch(d, RecursiveMode::NonRecursive);
            }
        } else if before.is_none() {
            let _ = w.watch(&l.root, RecursiveMode::Recursive);
        }
        if before.is_some() {
            return;
        }
        // The git directory, where the whole tree is not watched or it is elsewhere.
        if PER_FOLDER || !l.git_dir.starts_with(&l.root) {
            let _ = w.watch(&l.git_dir, RecursiveMode::NonRecursive);
            if l.common_dir != l.git_dir {
                let _ = w.watch(&l.common_dir, RecursiveMode::NonRecursive);
            }
            let refs = l.common_dir.join("refs");
            if refs.is_dir() {
                let _ = w.watch(&refs, RecursiveMode::Recursive);
            }
        }
    }

    /// Whether a report is of an entry that appeared, went away or was renamed (or anything).
    fn structural(kind: EventKind) -> bool {
        use notify::event::ModifyKind;
        matches!(
            kind,
            EventKind::Create(_)
                | EventKind::Remove(_)
                | EventKind::Modify(ModifyKind::Name(_) | ModifyKind::Any)
                | EventKind::Any
                | EventKind::Other
        )
    }

    /// What `reports` touched of `l`.
    pub(super) fn touched(
        l: &Layout,
        dirs: &HashSet<PathBuf>,
        reports: &[notify::Result<notify::Event>],
    ) -> Touched {
        let mut t = Touched::default();
        for r in reports {
            let Ok(e) = r else {
                // An error (an overflowing queue): anything may have changed.
                return Touched {
                    status: true,
                    refs: true,
                    rescan: true,
                };
            };
            if e.need_rescan() {
                return Touched {
                    status: true,
                    refs: true,
                    rescan: true,
                };
            }
            // Reading a file (and closing it) changes nothing.
            if matches!(e.kind, EventKind::Access(_)) {
                continue;
            }
            let s = structural(e.kind);
            for p in &e.paths {
                t |= classify(l, dirs, p, s);
            }
        }
        t
    }

    fn run(
        mut watcher: notify::RecommendedWatcher,
        l: &Layout,
        rx: &mpsc::Receiver<Msg>,
        named: &str,
        tell: &impl Fn(GitChanged),
    ) {
        let mut dirs = worktree_dirs(&l.root, MAX_DIRS);
        watch(&mut watcher, l, &dirs, None);
        let mut last = Instant::now()
            .checked_sub(MIN_GAP)
            .unwrap_or_else(Instant::now);
        loop {
            let first = match rx.recv() {
                Ok(Msg::Report(r)) => r,
                Ok(Msg::Stop) | Err(_) => return,
            };
            let start = Instant::now();
            let mut reports = vec![first];
            loop {
                let quiet = SETTLE.min(MAX_WAIT.saturating_sub(start.elapsed()));
                let gap = MIN_GAP.saturating_sub(last.elapsed());
                match rx.recv_timeout(quiet.max(gap)) {
                    Ok(Msg::Report(r)) => reports.push(r),
                    Ok(Msg::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                }
                if start.elapsed() >= MAX_WAIT && last.elapsed() >= MIN_GAP {
                    break;
                }
            }
            let t = touched(l, &dirs, &reports);
            if t.rescan {
                let now = worktree_dirs(&l.root, MAX_DIRS);
                watch(&mut watcher, l, &now, Some(&dirs));
                dirs = now;
            }
            if t.status || t.refs {
                tell(GitChanged {
                    root: named.to_owned(),
                    refs: t.refs,
                });
                last = Instant::now();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> Layout {
        Layout {
            root: PathBuf::from("/w/site"),
            git_dir: PathBuf::from("/w/site/.git"),
            common_dir: PathBuf::from("/w/site/.git"),
        }
    }

    fn dirs() -> HashSet<PathBuf> {
        ["/w/site", "/w/site/src", "/w/site/src/lib"]
            .into_iter()
            .map(PathBuf::from)
            .collect()
    }

    fn at(path: &str, structural: bool) -> Touched {
        classify(&layout(), &dirs(), Path::new(path), structural)
    }

    const STATUS: Touched = Touched {
        status: true,
        refs: false,
        rescan: false,
    };
    const REFS: Touched = Touched {
        status: true,
        refs: true,
        rescan: false,
    };
    const NOTHING: Touched = Touched {
        status: false,
        refs: false,
        rescan: false,
    };

    #[test]
    fn tells_refs_from_status_in_the_git_directory() {
        assert_eq!(at("/w/site/.git/HEAD", true), REFS);
        assert_eq!(at("/w/site/.git/refs/heads/feature/x", true), REFS);
        assert_eq!(at("/w/site/.git/refs/stash", true), REFS);
        assert_eq!(at("/w/site/.git/packed-refs", true), REFS);
        assert_eq!(at("/w/site/.git/FETCH_HEAD", false), REFS);
        assert_eq!(at("/w/site/.git/config", false), REFS);
        assert_eq!(at("/w/site/.git/index", true), STATUS);
        assert_eq!(at("/w/site/.git/MERGE_HEAD", true), STATUS);
        assert_eq!(at("/w/site/.git/rebase-merge/done", false), STATUS);
        assert_eq!(
            at("/w/site/.git/info/exclude", false),
            Touched {
                rescan: true,
                ..STATUS
            }
        );
        // Locks (the rename into place tells), objects, logs and the rest do not.
        assert_eq!(at("/w/site/.git/index.lock", true), NOTHING);
        assert_eq!(at("/w/site/.git/refs/heads/main.lock", true), NOTHING);
        assert_eq!(at("/w/site/.git/objects/ab/cdef", true), NOTHING);
        assert_eq!(at("/w/site/.git/logs/HEAD", false), NOTHING);
        assert_eq!(at("/w/site/.git/COMMIT_EDITMSG", false), NOTHING);
        assert_eq!(at("/w/site/.git", true), NOTHING);
    }

    #[test]
    fn working_tree_changes_count_where_git_does_not_ignore_them() {
        assert_eq!(at("/w/site/README.md", false), STATUS);
        assert_eq!(at("/w/site/src/lib/a.ts", false), STATUS);
        // Ignored folders (not among the watched ones) and what is in them.
        assert_eq!(at("/w/site/node_modules/x/index.js", true), NOTHING);
        assert_eq!(at("/w/site/target/debug/build", true), NOTHING);
        // A nested repository's git directory.
        assert_eq!(at("/w/site/src/vendor/.git/HEAD", true), NOTHING);
        // Elsewhere.
        assert_eq!(at("/w/other/a", true), NOTHING);
        // A watched folder that goes away, and a changed .gitignore: look through the tree again.
        assert_eq!(
            at("/w/site/src/lib", true),
            Touched {
                rescan: true,
                ..STATUS
            }
        );
        assert_eq!(
            at("/w/site/src/.gitignore", false),
            Touched {
                rescan: true,
                ..STATUS
            }
        );
        // A file that appears is no folder.
        assert_eq!(at("/w/site/src/new.ts", true), STATUS);
    }

    #[test]
    fn a_worktree_keeps_refs_in_the_main_repository() {
        let l = Layout {
            root: PathBuf::from("/w/wt"),
            git_dir: PathBuf::from("/w/site/.git/worktrees/wt"),
            common_dir: PathBuf::from("/w/site/.git"),
        };
        let d: HashSet<PathBuf> = [PathBuf::from("/w/wt")].into_iter().collect();
        let t = |p: &str| classify(&l, &d, Path::new(p), true);
        assert_eq!(t("/w/site/.git/worktrees/wt/HEAD"), REFS);
        assert_eq!(t("/w/site/.git/worktrees/wt/index"), STATUS);
        assert_eq!(t("/w/site/.git/refs/heads/main"), REFS);
        assert_eq!(t("/w/wt/file.txt"), STATUS);
    }

    fn git(dir: &Path, args: &[&str]) -> bool {
        std::process::Command::new("git")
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
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    #[test]
    fn finds_the_layout_and_the_folders_git_does_not_ignore() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let d = tmp.path();
        if !git(d, &["init", "-q"]) {
            return;
        }
        assert!(Layout::of(&d.join("nope")).is_none());
        let l = Layout::of(d).expect("layout");
        let real = std::fs::canonicalize(d).expect("real");
        assert_eq!(l.root, real);
        assert_eq!(l.git_dir, real.join(".git"));
        assert_eq!(l.common_dir, l.git_dir);
        for sub in [
            "src/lib",
            "node_modules/pkg",
            "build/out",
            ".github/workflows",
        ] {
            std::fs::create_dir_all(d.join(sub)).expect("mkdir");
        }
        std::fs::write(d.join(".gitignore"), "node_modules/\n/build\n").expect("write");
        let dirs = worktree_dirs(&real, MAX_DIRS);
        let rel: HashSet<String> = dirs
            .iter()
            .map(|p| {
                p.strip_prefix(&real)
                    .expect("inside")
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        let want: HashSet<String> = ["", "src", "src/lib", ".github", ".github/workflows"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        assert_eq!(rel, want);
        assert_eq!(worktree_dirs(&real, 2).len(), 2);

        // A worktree: its own git directory, refs in the main repository's.
        std::fs::write(d.join("a.txt"), "a").expect("write");
        if !(git(d, &["add", "."]) && git(d, &["commit", "-qm", "one"])) {
            return;
        }
        let wt = tmp.path().join("wt");
        if !git(
            d,
            &[
                "worktree",
                "add",
                "-q",
                wt.to_str().expect("utf-8"),
                "-b",
                "side",
            ],
        ) {
            return;
        }
        let w = Layout::of(&wt).expect("worktree layout");
        assert_eq!(w.common_dir, real.join(".git"));
        assert_eq!(w.git_dir, real.join(".git/worktrees/wt"));
    }

    #[cfg(desktop)]
    #[test]
    fn tells_what_changes_a_real_repository() {
        use std::sync::mpsc;
        use std::time::Duration;

        let tmp = tempfile::tempdir().expect("tempdir");
        let d = tmp.path();
        if !git(d, &["init", "-q"]) {
            return;
        }
        std::fs::create_dir_all(d.join("node_modules/pkg")).expect("mkdir");
        std::fs::write(d.join(".gitignore"), "node_modules/\n").expect("write");
        std::fs::write(d.join("a.txt"), "a").expect("write");
        assert!(git(d, &["add", "."]) && git(d, &["commit", "-qm", "one"]));

        let (tx, rx) = mpsc::channel();
        let named = d.to_string_lossy().into_owned();
        let running = backend::start(d, named.clone(), move |c| {
            let _ = tx.send(c);
        })
        .expect("watching");
        // Let the thread look through the tree and watch it.
        std::thread::sleep(Duration::from_millis(300));
        let next = || rx.recv_timeout(Duration::from_secs(5)).ok();
        let quiet = || {
            // Nothing (more) within a while.
            rx.recv_timeout(Duration::from_millis(1500)).ok()
        };
        // macOS' FSEvents may still report the commit above, made just before watching
        // started (its stream begins a little in the past): what comes now is not this test's.
        while quiet().is_some() {}

        // A file written by another program: the status.
        std::fs::write(d.join("a.txt"), "changed").expect("write");
        assert_eq!(
            next(),
            Some(GitChanged {
                root: named.clone(),
                refs: false
            })
        );
        assert_eq!(quiet(), None);
        // In an ignored folder: nothing.
        std::fs::write(d.join("node_modules/pkg/index.js"), "x").expect("write");
        assert_eq!(quiet(), None);
        // A commit in a terminal: refs.
        assert!(git(d, &["commit", "-qam", "two"]));
        let c = next().expect("told");
        assert!(c.refs);
        while quiet().is_some() {}
        // A folder that appears, and a file in it later: watched too.
        std::fs::create_dir(d.join("docs")).expect("mkdir");
        assert!(next().is_some());
        while quiet().is_some() {}
        std::fs::write(d.join("docs/guide.md"), "# Guide").expect("write");
        assert_eq!(
            next(),
            Some(GitChanged {
                root: named.clone(),
                refs: false
            })
        );
        while quiet().is_some() {}
        // A branch and a stash: refs.
        assert!(git(d, &["branch", "feature/x"]));
        assert!(next().is_some_and(|c| c.refs));
        while quiet().is_some() {}
        std::fs::write(d.join("a.txt"), "to stash").expect("write");
        assert!(next().is_some());
        while quiet().is_some() {}
        assert!(git(d, &["stash", "-q"]));
        assert!(next().is_some_and(|c| c.refs));
        while quiet().is_some() {}
        // Stopped: nothing more.
        drop(running);
        std::thread::sleep(Duration::from_millis(100));
        std::fs::write(d.join("a.txt"), "again").expect("write");
        assert_eq!(quiet(), None);
    }
}
