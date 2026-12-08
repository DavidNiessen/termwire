// SPDX-License-Identifier: GPL-3.0-or-later
//! Watching folders on this device for entries that appear, go away, are renamed or change
//! their permissions, so that what shows them follows without a refresh: the folders the
//! project explorer shows, and the folders on `PATH` that the terminal's command completion
//! and highlighting know the commands of.
//!
//! Each owner (a file tree, the command finder) names the folders it wants; a folder is
//! watched (not its subfolders) while any owner wants it. Changes are collected until they
//! settle, then each owner hears which of its folders changed: the app's own owners through a
//! callback, the UI's through the [`CHANGED_EVENT`] event with the folders' paths as the UI
//! named them (a watcher can report a folder by its real path, without symlinks).
//!
//! Only on desktop; on phones nothing is watched.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;

/// The event the UI gets with the folders (as it named them) whose entries changed.
pub const CHANGED_EVENT: &str = "fs://changed";
/// Most folders one owner can watch.
const MAX_PER_OWNER: usize = 2_000;
/// Most folders watched in all.
const MAX_WATCHED: usize = 8_000;

/// What an owner of the app itself does when some of its folders changed.
pub type Hook = Arc<dyn Fn(&[PathBuf]) + Send + Sync>;

struct Owner {
    dirs: HashSet<PathBuf>,
    /// `None`: an owner in the UI, told through [`CHANGED_EVENT`].
    hook: Option<Hook>,
}

struct Watched {
    /// How many owners want it.
    count: usize,
    /// Its path without symlinks, as some watchers report it.
    real: PathBuf,
    /// The watcher accepted it (it existed then) and has not reported it gone since.
    live: bool,
    /// It was lost (removed, renamed, replaced) and the watcher may still follow what was
    /// there before: let go of that before watching the path again.
    stale: bool,
}

#[derive(Default)]
struct Folders {
    owners: HashMap<String, Owner>,
    watched: HashMap<PathBuf, Watched>,
}

impl Folders {
    /// Marks the watched folders that are gone lost (for a watcher that does not report that,
    /// see [`backend::LOSES_SILENTLY`]); those.
    fn lose_missing(&mut self) -> HashSet<PathBuf> {
        let mut gone = HashSet::new();
        for (d, w) in &mut self.watched {
            if w.live && !d.is_dir() {
                w.live = false;
                w.stale = true;
                gone.insert(d.clone());
            }
        }
        gone
    }

    /// The watched folders a reported path is or is directly in, as owners named them.
    fn named(&self, reported: &Path, out: &mut HashSet<PathBuf>) {
        for candidate in [Some(reported), reported.parent()].into_iter().flatten() {
            for (dir, w) in &self.watched {
                if dir == candidate || w.real == candidate {
                    out.insert(dir.clone());
                }
            }
        }
    }

    /// Who wants to hear about `changed`: hooks with their folders, and the UI's folders.
    fn listeners(&self, changed: &HashSet<PathBuf>) -> (Vec<(Hook, Vec<PathBuf>)>, Vec<PathBuf>) {
        let mut hooks = Vec::new();
        let mut ui: HashSet<PathBuf> = HashSet::new();
        for owner in self.owners.values() {
            let mine: Vec<PathBuf> = owner.dirs.intersection(changed).cloned().collect();
            if mine.is_empty() {
                continue;
            }
            match &owner.hook {
                Some(h) => hooks.push((h.clone(), mine)),
                None => ui.extend(mine),
            }
        }
        let mut ui: Vec<PathBuf> = ui.into_iter().collect();
        ui.sort();
        (hooks, ui)
    }
}

/// The folders being watched, and the watcher.
#[derive(Default)]
pub struct FsWatch {
    folders: Arc<Mutex<Folders>>,
    #[cfg(desktop)]
    watcher: Mutex<Option<backend::Backend>>,
}

impl FsWatch {
    /// Makes `dirs` the folders owner `owner` wants watched (none: it wants nothing).
    /// `hook` is told about changes; without one, the UI is (see [`CHANGED_EVENT`]).
    pub fn set(&self, app: &tauri::AppHandle, owner: &str, dirs: Vec<PathBuf>, hook: Option<Hook>) {
        let mut dirs: HashSet<PathBuf> = dirs.into_iter().filter(|d| d.is_absolute()).collect();
        if dirs.len() > MAX_PER_OWNER {
            dirs = dirs.into_iter().take(MAX_PER_OWNER).collect();
        }
        let (added, removed) = {
            let mut f = self.folders.lock();
            let before = f.owners.remove(owner).map(|o| o.dirs).unwrap_or_default();
            let added: Vec<PathBuf> = dirs.difference(&before).cloned().collect();
            let removed: Vec<PathBuf> = before.difference(&dirs).cloned().collect();
            if !dirs.is_empty() {
                f.owners.insert(owner.to_owned(), Owner { dirs, hook });
            }
            (added, removed)
        };
        self.update(app, &added, &removed);
    }

    /// Forgets the owners whose name starts with `prefix` (a window's, after it reloaded).
    pub fn forget(&self, app: &tauri::AppHandle, prefix: &str) {
        let removed: Vec<PathBuf> = {
            let mut f = self.folders.lock();
            let gone: Vec<String> = f
                .owners
                .keys()
                .filter(|k| k.starts_with(prefix))
                .cloned()
                .collect();
            gone.iter()
                .filter_map(|k| f.owners.remove(k))
                .flat_map(|o| o.dirs)
                .collect()
        };
        self.update(app, &[], &removed);
    }

    /// Watches again the folders that were lost and exist again; those it watches now.
    #[cfg(desktop)]
    fn revive(&self) -> Vec<PathBuf> {
        let mut backend = self.watcher.lock();
        let Some(b) = backend.as_mut() else {
            return Vec::new();
        };
        b.revive(&mut self.folders.lock())
    }

    /// Starts and stops watching folders as owners came and went.
    #[cfg_attr(not(desktop), allow(unused_variables))]
    fn update(&self, app: &tauri::AppHandle, added: &[PathBuf], removed: &[PathBuf]) {
        #[cfg(desktop)]
        {
            let mut backend = self.watcher.lock();
            if backend.is_none() && !added.is_empty() {
                *backend =
                    backend::Backend::start(backend::AppSink(app.clone()), self.folders.clone());
            }
            let Some(b) = backend.as_mut() else {
                return;
            };
            let mut f = self.folders.lock();
            for d in removed {
                let Some(w) = f.watched.get_mut(d) else {
                    continue;
                };
                w.count -= 1;
                if w.count == 0 {
                    if w.live || w.stale {
                        b.unwatch(d);
                    }
                    f.watched.remove(d);
                }
            }
            for d in added {
                if let Some(w) = f.watched.get_mut(d) {
                    w.count += 1;
                    if !w.live {
                        b.rewatch(d, w);
                    }
                    continue;
                }
                if f.watched.len() >= MAX_WATCHED {
                    tracing::warn!("not watching more than {MAX_WATCHED} folders");
                    continue;
                }
                let real = std::fs::canonicalize(d).unwrap_or_else(|_| d.clone());
                let live = b.watch(d);
                f.watched.insert(
                    d.clone(),
                    Watched {
                        count: 1,
                        real,
                        live,
                        stale: false,
                    },
                );
            }
        }
    }
}

#[cfg(desktop)]
mod backend {
    //! The watcher of the operating system (inotify, FSEvents, ReadDirectoryChangesW), and the
    //! thread that collects what it reports.

    use std::collections::HashSet;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use notify::event::{EventKind, ModifyKind};
    use notify::{RecursiveMode, Watcher};
    use parking_lot::Mutex;
    use tauri::{Emitter, Manager};

    use super::{CHANGED_EVENT, Folders, Watched};

    /// How long reports are collected after the first one (a `git checkout` or an unpacked
    /// archive changes many entries at once).
    const SETTLE: Duration = Duration::from_millis(150);
    /// The longest changes wait while reports keep coming.
    const MAX_WAIT: Duration = Duration::from_secs(1);
    /// The shortest time between two rounds of telling (a log file in a watched folder can
    /// change all the time on Windows, where writes are not told apart from other changes).
    const MIN_GAP: Duration = Duration::from_millis(500);
    /// How often folders that were lost are looked for while some are (a watched folder whose
    /// parent is not watched, such as a tree's own folder, tells nobody when it is back).
    const REVIVE_POLL: Duration = Duration::from_secs(2);
    /// The watcher says nothing when a watched folder itself is removed: on Windows, notify
    /// stops watching it quietly (`ReadDirectoryChangesW` fails with access denied), so only a
    /// watched parent tells. Watched folders are then looked for as lost ones are.
    pub(super) const LOSES_SILENTLY: bool = cfg!(windows);

    pub struct Backend {
        watcher: notify::RecommendedWatcher,
    }

    /// Where the collected changes go.
    pub trait Sink: Send + 'static {
        /// Watches again the folders that are back after they were removed; those.
        fn revive(&self) -> Vec<PathBuf>;
        /// Tells the UI which of its folders changed.
        fn tell(&self, dirs: &[PathBuf]);
    }

    /// The app: [`super::FsWatch`] and the UI's event.
    pub struct AppSink(pub tauri::AppHandle);

    impl Sink for AppSink {
        fn revive(&self) -> Vec<PathBuf> {
            self.0.state::<super::FsWatch>().revive()
        }

        fn tell(&self, dirs: &[PathBuf]) {
            let paths: Vec<String> = dirs
                .iter()
                .map(|d| d.to_string_lossy().into_owned())
                .collect();
            let _ = self.0.emit(CHANGED_EVENT, paths);
        }
    }

    impl Backend {
        pub fn start(sink: impl Sink, folders: Arc<Mutex<Folders>>) -> Option<Self> {
            let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
            let watcher = match notify::recommended_watcher(tx) {
                Ok(w) => w,
                Err(e) => {
                    tracing::warn!("cannot watch folders: {e}");
                    return None;
                }
            };
            std::thread::Builder::new()
                .name("fs-watch".into())
                .spawn(move || collect(&rx, &sink, &folders))
                .ok()?;
            Some(Self { watcher })
        }

        /// Watches folder `dir` (not its subfolders); whether that worked.
        pub fn watch(&mut self, dir: &Path) -> bool {
            self.watcher.watch(dir, RecursiveMode::NonRecursive).is_ok()
        }

        pub fn unwatch(&mut self, dir: &Path) {
            let _ = self.watcher.unwatch(dir);
        }

        /// Watches lost folder `dir` again if it is there (letting go of a watch that may
        /// follow what was there before); whether it is watched now.
        pub(super) fn rewatch(&mut self, dir: &Path, w: &mut Watched) -> bool {
            if w.stale {
                self.unwatch(dir);
                w.stale = false;
            }
            if dir.is_dir() && self.watch(dir) {
                w.live = true;
                w.real = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
            }
            w.live
        }

        /// Watches again the lost folders that are back; those.
        pub(super) fn revive(&mut self, f: &mut Folders) -> Vec<PathBuf> {
            let mut back = Vec::new();
            for (d, w) in &mut f.watched {
                if !w.live && self.rewatch(d, w) {
                    back.push(d.clone());
                }
            }
            back
        }
    }

    /// Whether a report can change what a listing of the folder shows. Reading a file, and
    /// writing to one where the watcher tells writes apart, does not.
    pub(super) fn changes_listing(kind: EventKind) -> bool {
        !matches!(
            kind,
            EventKind::Access(_) | EventKind::Modify(ModifyKind::Data(_))
        )
    }

    /// Collects reports until they settle, then tells the owners of the folders they touch.
    fn collect(
        rx: &mpsc::Receiver<notify::Result<notify::Event>>,
        sink: &impl Sink,
        folders: &Mutex<Folders>,
    ) {
        let mut last = Instant::now()
            .checked_sub(MIN_GAP)
            .unwrap_or_else(Instant::now);
        loop {
            // Wait for the first report of a round (the thread ends with the watcher); while
            // folders are lost, or may be lost without a word, look for them now and then.
            let look = {
                let f = folders.lock();
                f.watched.values().any(|w| !w.live) || (LOSES_SILENTLY && !f.watched.is_empty())
            };
            let first = if look {
                match rx.recv_timeout(REVIVE_POLL) {
                    Ok(e) => e,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        let mut changed = if LOSES_SILENTLY {
                            folders.lock().lose_missing()
                        } else {
                            HashSet::new()
                        };
                        changed.extend(sink.revive());
                        if !changed.is_empty() {
                            tell(sink, folders, &changed);
                            last = Instant::now();
                        }
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            } else {
                let Ok(first) = rx.recv() else {
                    return;
                };
                first
            };
            let start = Instant::now();
            let mut events = vec![first];
            loop {
                let quiet = SETTLE.min(MAX_WAIT.saturating_sub(start.elapsed()));
                let gap = MIN_GAP.saturating_sub(last.elapsed());
                match rx.recv_timeout(quiet.max(gap)) {
                    Ok(e) => events.push(e),
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
                if start.elapsed() >= MAX_WAIT && last.elapsed() >= MIN_GAP {
                    break;
                }
            }
            let mut changed = changed_folders(&mut folders.lock(), &events);
            if changed.is_empty() {
                continue;
            }
            // A folder that was lost and is back (a rebuilt `build/`) is watched again.
            changed.extend(sink.revive());
            tell(sink, folders, &changed);
            last = Instant::now();
        }
    }

    /// Tells the owners of folders `changed` about them.
    fn tell(sink: &impl Sink, folders: &Mutex<Folders>, changed: &HashSet<PathBuf>) {
        let (hooks, ui) = folders.lock().listeners(changed);
        for (hook, dirs) in hooks {
            hook(&dirs);
        }
        if !ui.is_empty() {
            sink.tell(&ui);
        }
    }

    /// The watched folders (as owners named them) whose listing `events` changed. A watched
    /// folder reported removed, renamed or replaced (something moved to its path) is marked
    /// lost: it is watched again (afresh) once a folder is there.
    pub(super) fn changed_folders(
        f: &mut Folders,
        events: &[notify::Result<notify::Event>],
    ) -> HashSet<PathBuf> {
        let mut changed = HashSet::new();
        let mut rescan = false;
        for e in events {
            let Ok(e) = e else {
                // An error (an overflowing queue): anything may have changed.
                rescan = true;
                continue;
            };
            if e.need_rescan() {
                rescan = true;
                continue;
            }
            if !changes_listing(e.kind) {
                continue;
            }
            let lost = matches!(
                e.kind,
                EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
            );
            for p in &e.paths {
                f.named(p, &mut changed);
                if !lost {
                    continue;
                }
                for (d, w) in &mut f.watched {
                    if d == p || w.real == *p {
                        w.live = false;
                        w.stale = true;
                    }
                }
            }
        }
        if rescan {
            changed.extend(f.watched.keys().cloned());
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders(owners: &[(&str, &[&str], bool)]) -> Folders {
        let mut f = Folders::default();
        for (name, dirs, hook) in owners {
            let dirs: HashSet<PathBuf> = dirs.iter().map(PathBuf::from).collect();
            for d in &dirs {
                f.watched
                    .entry(d.clone())
                    .or_insert_with(|| Watched {
                        count: 0,
                        real: d.clone(),
                        live: true,
                        stale: false,
                    })
                    .count += 1;
            }
            let hook: Option<Hook> = hook.then(|| Arc::new(|_: &[PathBuf]| {}) as Hook);
            f.owners.insert((*name).to_owned(), Owner { dirs, hook });
        }
        f
    }

    #[test]
    fn names_the_folder_an_entry_is_in() {
        let mut f = folders(&[("ui:main:tree", &["/w/site", "/w/site/src"], false)]);
        // Reported by its real path (macOS reports /private/var for /var).
        f.watched
            .get_mut(Path::new("/w/site/src"))
            .expect("watched")
            .real = PathBuf::from("/real/site/src");
        let mut out = HashSet::new();
        f.named(Path::new("/w/site/deploy.sh"), &mut out);
        f.named(Path::new("/real/site/src/new.ts"), &mut out);
        f.named(Path::new("/elsewhere/x"), &mut out);
        let mut out: Vec<PathBuf> = out.into_iter().collect();
        out.sort();
        assert_eq!(
            out,
            [PathBuf::from("/w/site"), PathBuf::from("/w/site/src")]
        );
    }

    #[test]
    fn tells_each_owner_about_its_own_folders() {
        let f = folders(&[
            ("ui:main:a", &["/w/a", "/w/shared"], false),
            ("ui:main:b", &["/w/shared"], false),
            ("commands:local", &["/usr/local/bin"], true),
        ]);
        let changed: HashSet<PathBuf> = ["/w/shared", "/usr/local/bin", "/w/other"]
            .iter()
            .map(PathBuf::from)
            .collect();
        let (hooks, ui) = f.listeners(&changed);
        assert_eq!(ui, [PathBuf::from("/w/shared")]);
        assert_eq!(hooks.len(), 1);
        assert_eq!(hooks[0].1, [PathBuf::from("/usr/local/bin")]);
    }

    /// A sink that hands what it is told to the test, and watches lost folders again as the
    /// app does.
    #[cfg(desktop)]
    struct TestSink {
        told: std::sync::mpsc::Sender<Vec<PathBuf>>,
        backend: Arc<Mutex<Option<backend::Backend>>>,
        folders: Arc<Mutex<Folders>>,
    }

    #[cfg(desktop)]
    impl backend::Sink for TestSink {
        fn revive(&self) -> Vec<PathBuf> {
            let mut b = self.backend.lock();
            match b.as_mut() {
                Some(b) => b.revive(&mut self.folders.lock()),
                None => Vec::new(),
            }
        }

        fn tell(&self, dirs: &[PathBuf]) {
            let _ = self.told.send(dirs.to_vec());
        }
    }

    /// A watcher of the system over `dirs` (owned by the UI), and what it tells.
    #[cfg(desktop)]
    fn system_watcher(
        dirs: &[&Path],
    ) -> (
        Arc<Mutex<Option<backend::Backend>>>,
        std::sync::mpsc::Receiver<Vec<PathBuf>>,
    ) {
        let folders = Arc::new(Mutex::new(Folders::default()));
        let backend = Arc::new(Mutex::new(None));
        let (tx, rx) = std::sync::mpsc::channel();
        let sink = TestSink {
            told: tx,
            backend: backend.clone(),
            folders: folders.clone(),
        };
        let mut b = backend::Backend::start(sink, folders.clone()).expect("watcher");
        let mut f = folders.lock();
        for d in dirs {
            let real = std::fs::canonicalize(d).expect("real");
            assert!(b.watch(d));
            f.watched.insert(
                d.to_path_buf(),
                Watched {
                    count: 1,
                    real,
                    live: true,
                    stale: false,
                },
            );
        }
        f.owners.insert(
            "ui:main:tree".into(),
            Owner {
                dirs: dirs.iter().map(|d| d.to_path_buf()).collect(),
                hook: None,
            },
        );
        drop(f);
        *backend.lock() = Some(b);
        (backend, rx)
    }

    /// Waits (up to 10 s) until `rx` tells about `want`.
    #[cfg(desktop)]
    fn told(rx: &std::sync::mpsc::Receiver<Vec<PathBuf>>, want: &Path) -> bool {
        use std::time::{Duration, Instant};
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Ok(dirs) = rx.recv_timeout(Duration::from_millis(200))
                && dirs.iter().any(|d| d == want)
            {
                return true;
            }
        }
        false
    }

    /// Forgets what `rx` was told so far (after the reports of a step settled).
    #[cfg(desktop)]
    fn settle(rx: &std::sync::mpsc::Receiver<Vec<PathBuf>>) {
        std::thread::sleep(std::time::Duration::from_millis(700));
        while rx.try_recv().is_ok() {}
    }

    #[cfg(desktop)]
    #[test]
    fn hears_about_new_files_folders_and_permissions_from_the_system() {
        let dir = tempfile::tempdir().expect("tmp");
        let root = dir.path().to_path_buf();
        let sub = root.join("bin");
        std::fs::create_dir(&sub).expect("mkdir");
        let (backend, rx) = system_watcher(&[&root, &sub]);
        // A new script in a subfolder: that folder, not the one above.
        let script = sub.join("deploy.sh");
        std::fs::write(&script, "#!/bin/sh\n").expect("write");
        assert!(told(&rx, &sub));
        // Made executable.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            settle(&rx);
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
            assert!(told(&rx, &sub));
        }
        // A new file in the top folder: that folder.
        settle(&rx);
        std::fs::write(root.join("a.txt"), "a").expect("write");
        assert!(told(&rx, &root));
        // New folders, nested ones (`mkdir -p`) in the top one and one in the subfolder.
        settle(&rx);
        std::fs::create_dir_all(root.join("src/main/kotlin")).expect("mkdir -p");
        assert!(told(&rx, &root));
        settle(&rx);
        std::fs::create_dir(sub.join("tools")).expect("mkdir");
        assert!(told(&rx, &sub));
        // A folder renamed and removed.
        settle(&rx);
        std::fs::rename(root.join("src"), root.join("source")).expect("mv");
        assert!(told(&rx, &root));
        settle(&rx);
        std::fs::remove_dir(sub.join("tools")).expect("rmdir");
        assert!(told(&rx, &sub));
        drop(backend);
    }

    #[cfg(desktop)]
    #[test]
    fn watches_a_folder_again_when_it_is_replaced() {
        let dir = tempfile::tempdir().expect("tmp");
        let root = dir.path().to_path_buf();
        let build = root.join("build");
        std::fs::create_dir(&build).expect("mkdir");
        let (_backend, rx) = system_watcher(&[&root, &build]);

        // Rebuilt: removed, made again, filled.
        std::fs::remove_dir(&build).expect("rm");
        std::fs::create_dir(&build).expect("mkdir");
        settle(&rx);
        std::fs::write(build.join("out.js"), "").expect("write");
        assert!(told(&rx, &build));

        // Renamed away, and another folder made under its name: the new one is watched, not
        // the old one wherever it went.
        settle(&rx);
        std::fs::rename(&build, root.join("old-build")).expect("mv");
        std::fs::create_dir(&build).expect("mkdir");
        settle(&rx);
        std::fs::write(build.join("next.js"), "").expect("write");
        assert!(told(&rx, &build));
        settle(&rx);
        std::fs::write(root.join("old-build/stray.js"), "").expect("write");
        std::thread::sleep(std::time::Duration::from_millis(700));
        assert!(rx.try_iter().all(|dirs| !dirs.contains(&build)));
    }

    #[cfg(desktop)]
    #[test]
    fn finds_a_watched_folder_nobody_watches_the_parent_of_when_it_is_back() {
        let dir = tempfile::tempdir().expect("tmp");
        let project = dir.path().join("project");
        std::fs::create_dir(&project).expect("mkdir");
        // Only the project itself is watched (a tree's own folder), not the folder it is in.
        let (_backend, rx) = system_watcher(&[&project]);
        std::fs::remove_dir(&project).expect("rm");
        assert!(told(&rx, &project));
        settle(&rx);
        std::fs::create_dir(&project).expect("mkdir");
        // Looked for now and then: told that it is back, and watched again.
        assert!(told(&rx, &project));
        settle(&rx);
        std::fs::write(project.join("README.md"), "").expect("write");
        assert!(told(&rx, &project));
    }

    #[cfg(desktop)]
    #[test]
    fn only_changes_to_entries_count() {
        use notify::event::{
            AccessKind, CreateKind, DataChange, EventKind, MetadataKind, ModifyKind, RemoveKind,
            RenameMode,
        };
        let changes = backend::changes_listing;
        assert!(changes(EventKind::Create(CreateKind::File)));
        assert!(changes(EventKind::Remove(RemoveKind::Any)));
        assert!(changes(EventKind::Modify(ModifyKind::Name(
            RenameMode::Both
        ))));
        // `chmod +x` makes a script a command.
        assert!(changes(EventKind::Modify(ModifyKind::Metadata(
            MetadataKind::Permissions
        ))));
        assert!(!changes(EventKind::Modify(ModifyKind::Data(
            DataChange::Content
        ))));
        assert!(!changes(EventKind::Access(AccessKind::Read)));
    }

    #[cfg(desktop)]
    #[test]
    fn a_watched_folder_that_is_gone_is_lost() {
        let dir = tempfile::tempdir().expect("tmp");
        let project = dir.path().join("project");
        std::fs::create_dir(&project).expect("mkdir");
        let name = project.to_string_lossy().into_owned();
        let mut f = folders(&[("ui:main:t", &[name.as_str()], false)]);
        assert!(f.lose_missing().is_empty());
        std::fs::remove_dir(&project).expect("rm");
        assert_eq!(f.lose_missing(), HashSet::from([project.clone()]));
        let w = &f.watched[&project];
        assert!(!w.live && w.stale);
        // Told once: it is lost now.
        assert!(f.lose_missing().is_empty());
    }

    #[test]
    fn a_removed_or_renamed_folder_is_lost_and_errors_mean_everything() {
        use notify::event::{CreateKind, EventKind, ModifyKind, RemoveKind, RenameMode};
        let mut f = folders(&[("ui:main:t", &["/w", "/w/build"], false)]);
        let removed = notify::Event::new(EventKind::Remove(RemoveKind::Folder))
            .add_path(PathBuf::from("/w/build"));
        let changed = backend::changed_folders(&mut f, &[Ok(removed)]);
        assert!(changed.contains(Path::new("/w")));
        assert!(!f.watched[Path::new("/w/build")].live);

        // Renamed away, or something renamed to its path: lost as well.
        let mut f = folders(&[("ui:main:t", &["/w", "/w/a", "/w/b"], false)]);
        let renamed = notify::Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(PathBuf::from("/w/a"))
            .add_path(PathBuf::from("/w/b"));
        let changed = backend::changed_folders(&mut f, &[Ok(renamed)]);
        assert!(changed.contains(Path::new("/w")));
        assert!(!f.watched[Path::new("/w/a")].live && f.watched[Path::new("/w/a")].stale);
        assert!(!f.watched[Path::new("/w/b")].live);
        // Entries changing in a folder do not lose it.
        let mut f = folders(&[("ui:main:t", &["/w", "/w/build"], false)]);
        let created = notify::Event::new(EventKind::Create(CreateKind::Folder))
            .add_path(PathBuf::from("/w/build/sub"));
        let changed = backend::changed_folders(&mut f, &[Ok(created)]);
        assert!(changed.contains(Path::new("/w/build")) && f.watched[Path::new("/w/build")].live);

        let created = notify::Event::new(EventKind::Create(CreateKind::File))
            .add_path(PathBuf::from("/w/run.sh"));
        let changed = backend::changed_folders(&mut f, &[Ok(created)]);
        assert_eq!(changed.len(), 1);
        let changed = backend::changed_folders(&mut f, &[Err(notify::Error::generic("overflow"))]);
        assert_eq!(changed.len(), 2);
    }
}
