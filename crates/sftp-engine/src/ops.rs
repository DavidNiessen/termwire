// SPDX-License-Identifier: GPL-3.0-or-later
//! Batch operations within one file system: moving several entries into a directory.
//!
//! SFTP has no server-side copy, so a "move" is a rename on the same file system; copies
//! between file systems go through the [`TransferQueue`](crate::TransferQueue).

use crate::error::FsError;
use crate::fs::{FileSystem, FsKind};
use crate::transfer::unique_path;

/// What [`move_into`] does when the target directory already has an entry of the same name.
///
/// There is deliberately no "overwrite": replacing a directory would need a recursive delete
/// of the existing one, which is too destructive for a drag-and-drop gesture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveConflict {
    /// Leave the source where it is.
    Skip,
    /// Move it under the first free `name (n).ext`.
    KeepBoth,
}

/// Outcome of [`move_into`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MoveReport {
    /// `(from, to)` for every entry that was moved.
    pub moved: Vec<(String, String)>,
    /// Sources left in place: already in the target directory, or a name conflict with
    /// [`MoveConflict::Skip`].
    pub skipped: Vec<String>,
    /// Sources whose rename failed (the batch continues with the next one).
    pub failed: Vec<(String, FsError)>,
}

/// Splits a path into comparable components. Local paths on Windows compare
/// case-insensitively and accept both separators; `\\?\` verbatim prefixes are ignored.
fn components(kind: FsKind, path: &str) -> Vec<String> {
    let windows_local = kind == FsKind::Local && cfg!(windows);
    let path = if windows_local {
        crate::local::strip_verbatim(path)
    } else {
        path.to_owned()
    };
    let parts = path.split(|c| c == '/' || (windows_local && c == '\\'));
    parts
        .filter(|p| !p.is_empty() && *p != ".")
        .map(|p| {
            if windows_local {
                p.to_lowercase()
            } else {
                p.to_owned()
            }
        })
        .collect()
}

/// Whether `path` is `ancestor` itself or lies below it (purely lexical; both paths should be
/// absolute and normalized, as listings return them).
#[must_use]
pub fn is_same_or_inside(kind: FsKind, ancestor: &str, path: &str) -> bool {
    let a = components(kind, ancestor);
    let p = components(kind, path);
    p.len() >= a.len() && a.iter().zip(&p).all(|(x, y)| x == y)
}

/// Moves `sources` into directory `dir` on the same file system (one rename each).
///
/// The whole batch is rejected before anything is renamed when `dir` is not a directory or
/// lies inside one of the sources (a folder cannot be moved into itself). Name conflicts are
/// handled per `conflict`; entries already in `dir` are skipped.
pub async fn move_into(
    fs: &dyn FileSystem,
    sources: &[String],
    dir: &str,
    conflict: MoveConflict,
) -> Result<MoveReport, FsError> {
    let target = fs.stat(dir).await?;
    if !target.is_dir_like() {
        return Err(FsError::NotADirectory(dir.to_owned()));
    }
    let kind = fs.kind();
    for src in sources {
        if is_same_or_inside(kind, src, dir) {
            return Err(FsError::Unsupported(format!(
                "{src} cannot be moved into itself"
            )));
        }
    }
    let target_dir = components(kind, dir);
    let mut report = MoveReport::default();
    for src in sources {
        let Some(name) = fs.file_name(src) else {
            report
                .failed
                .push((src.clone(), FsError::UnsafePath(src.clone())));
            continue;
        };
        let already_there = fs
            .parent(src)
            .is_some_and(|p| components(kind, &p) == target_dir);
        if already_there {
            report.skipped.push(src.clone());
            continue;
        }
        let mut dest = match fs.join(dir, &name) {
            Ok(d) => d,
            Err(e) => {
                report.failed.push((src.clone(), e));
                continue;
            }
        };
        match fs.exists(&dest).await {
            Ok(false) => {}
            Ok(true) => match conflict {
                MoveConflict::Skip => {
                    report.skipped.push(src.clone());
                    continue;
                }
                MoveConflict::KeepBoth => match unique_path(fs, &dest).await {
                    Ok(d) => dest = d,
                    Err(e) => {
                        report.failed.push((src.clone(), e));
                        continue;
                    }
                },
            },
            Err(e) => {
                report.failed.push((src.clone(), e));
                continue;
            }
        }
        match fs.rename(src, &dest).await {
            Ok(()) => report.moved.push((src.clone(), dest)),
            Err(e) => report.failed.push((src.clone(), e)),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Local;

    #[test]
    fn remote_ancestry_is_component_wise() {
        let r = FsKind::Remote;
        assert!(is_same_or_inside(r, "/srv/app", "/srv/app"));
        assert!(is_same_or_inside(r, "/srv/app", "/srv/app/"));
        assert!(is_same_or_inside(r, "/srv/app", "/srv/app/logs/x"));
        assert!(is_same_or_inside(r, "/", "/srv"));
        assert!(!is_same_or_inside(r, "/srv/app", "/srv/application"));
        assert!(!is_same_or_inside(r, "/srv/app", "/srv"));
        // Remote paths are case-sensitive and never use backslashes as separators.
        assert!(!is_same_or_inside(r, "/srv/App", "/srv/app/x"));
        assert!(!is_same_or_inside(r, "/srv/a", "/srv/a\\b"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_local_ancestry_ignores_case_and_verbatim_prefix() {
        let l = FsKind::Local;
        assert!(is_same_or_inside(l, r"C:\Users\Me", r"c:\users\me\Docs"));
        assert!(is_same_or_inside(
            l,
            r"\\?\C:\Users\Me",
            r"C:/Users/Me/Docs"
        ));
        assert!(!is_same_or_inside(l, r"C:\Users\Me", r"C:\Users\Meg"));
    }

    fn write(path: &std::path::Path, data: &str) {
        std::fs::write(path, data).expect("write");
    }

    #[tokio::test]
    async fn moves_files_and_folders_into_a_directory() {
        let d = tempfile::tempdir().expect("tempdir");
        let root = d.path();
        write(&root.join("a.txt"), "a");
        std::fs::create_dir_all(root.join("folder/inner")).expect("mkdir");
        write(&root.join("folder/inner/b.txt"), "b");
        std::fs::create_dir(root.join("target")).expect("mkdir");
        let p = |s: &str| root.join(s).to_string_lossy().into_owned();

        let report = move_into(
            &Local,
            &[p("a.txt"), p("folder")],
            &p("target"),
            MoveConflict::Skip,
        )
        .await
        .expect("move");
        assert_eq!(report.moved.len(), 2);
        assert!(report.skipped.is_empty() && report.failed.is_empty());
        assert!(root.join("target/a.txt").is_file());
        assert!(root.join("target/folder/inner/b.txt").is_file());
        assert!(!root.join("a.txt").exists());
    }

    #[tokio::test]
    async fn refuses_to_move_a_folder_into_itself() {
        let d = tempfile::tempdir().expect("tempdir");
        let root = d.path();
        std::fs::create_dir_all(root.join("folder/sub")).expect("mkdir");
        write(&root.join("x.txt"), "x");
        let p = |s: &str| root.join(s).to_string_lossy().into_owned();
        for dir in ["folder", "folder/sub"] {
            let err = move_into(
                &Local,
                &[p("x.txt"), p("folder")],
                &p(dir),
                MoveConflict::Skip,
            )
            .await
            .expect_err("must refuse");
            assert!(matches!(err, FsError::Unsupported(_)), "{err:?}");
        }
        // Nothing was moved, not even the valid file listed first.
        assert!(root.join("x.txt").is_file());
        let err = move_into(&Local, &[p("folder")], &p("x.txt"), MoveConflict::Skip)
            .await
            .expect_err("not a directory");
        assert!(matches!(err, FsError::NotADirectory(_)), "{err:?}");
    }

    #[tokio::test]
    async fn name_conflicts_skip_or_keep_both() {
        let d = tempfile::tempdir().expect("tempdir");
        let root = d.path();
        std::fs::create_dir_all(root.join("src")).expect("mkdir");
        std::fs::create_dir_all(root.join("dst")).expect("mkdir");
        write(&root.join("src/n.txt"), "new");
        write(&root.join("dst/n.txt"), "old");
        let p = |s: &str| root.join(s).to_string_lossy().into_owned();

        let report = move_into(&Local, &[p("src/n.txt")], &p("dst"), MoveConflict::Skip)
            .await
            .expect("move");
        assert_eq!(report.skipped, vec![p("src/n.txt")]);
        assert_eq!(
            std::fs::read_to_string(root.join("dst/n.txt")).expect("read"),
            "old"
        );

        let report = move_into(&Local, &[p("src/n.txt")], &p("dst"), MoveConflict::KeepBoth)
            .await
            .expect("move");
        assert_eq!(report.moved.len(), 1);
        assert_eq!(
            std::fs::read_to_string(root.join("dst/n.txt")).expect("read"),
            "old"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("dst/n (1).txt")).expect("read"),
            "new"
        );

        // Already in the target directory: nothing to do.
        let report = move_into(&Local, &[p("dst/n.txt")], &p("dst"), MoveConflict::KeepBoth)
            .await
            .expect("move");
        assert_eq!(report.skipped, vec![p("dst/n.txt")]);
        assert!(report.moved.is_empty());
    }
}
