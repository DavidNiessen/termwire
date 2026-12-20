// SPDX-License-Identifier: GPL-3.0-or-later
//! Folders the user trusts: code from a project there may run on this device. Language servers
//! start only in them (they run build scripts and plugins), and git runs a repository's hooks
//! and filters (such as Git LFS) only there.
//!
//! The list is `trusted` in the device-only settings document `editor-lsp` (where it was kept
//! when only language servers used it); a folder covers its subfolders. Folders on servers are
//! never trusted.

use std::path::{Component, Path, PathBuf};

use crate::lsp::{LSP_DOC, LspPrefs};

/// Whether folder `path` on this device is trusted (it or a folder above it is in the list).
pub fn is_trusted(app: &tauri::AppHandle, path: &Path) -> bool {
    covers(&crate::prefs::load::<LspPrefs>(app, LSP_DOC).trusted, path)
}

/// Whether `path` is one of the folders `trusted` or inside one.
pub fn covers(trusted: &[String], path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let Some(path) = comparable(path) else {
        return false;
    };
    trusted.iter().any(|t| {
        let t = Path::new(t);
        t.is_absolute() && comparable(t).is_some_and(|t| path.starts_with(t))
    })
}

/// `path` as it is compared with trusted folders: canonical (symlinks and `..` resolved,
/// without Windows' `\\?\` prefix, which the trusted list never has), and in lower case on
/// Windows, whose paths ignore case.
///
/// A path that does not exist yet (such as the folder a clone is about to create) is its
/// deepest existing folder, canonical, with the rest appended; the rest must be plain names:
/// `..` there cannot be resolved without the folders it climbs out of, and taken literally
/// `<trusted>/../../elsewhere` would look like a folder inside `<trusted>`. Such a path, or one
/// that cannot be resolved for any other reason, is `None`: never trusted.
fn comparable(path: &Path) -> Option<PathBuf> {
    let path = canonical(path)?;
    Some(if cfg!(windows) {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    } else {
        path
    })
}

fn canonical(path: &Path) -> Option<PathBuf> {
    for existing in path.ancestors() {
        match dunce::canonicalize(existing) {
            Ok(base) => {
                let rest = path.strip_prefix(existing).ok()?;
                if !rest.components().all(|c| matches!(c, Component::Normal(_))) {
                    return None;
                }
                return Some(base.join(rest));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn list(p: &Path) -> Vec<String> {
        vec![p.to_string_lossy().into_owned()]
    }

    #[test]
    fn covers_existing_and_future_folders_inside() {
        let dir = tempfile::tempdir().unwrap();
        let trusted = dir.path().join("trusted");
        std::fs::create_dir_all(trusted.join("existing")).unwrap();
        let t = list(&trusted);
        assert!(covers(&t, &trusted));
        assert!(covers(&t, &trusted.join("existing")));
        assert!(covers(&t, &trusted.join("new").join("clone")));
        // `..` that resolves inside the folder is fine where the folders exist.
        assert!(covers(&t, &trusted.join("existing").join("..").join("x")));
        assert!(!covers(&t, &dir.path().join("other")));
        assert!(!covers(&t, Path::new("relative")));
    }

    #[test]
    fn climbing_out_through_missing_folders_is_not_trusted() {
        let dir = tempfile::tempdir().unwrap();
        let trusted = dir.path().join("trusted");
        std::fs::create_dir_all(&trusted).unwrap();
        let t = list(&trusted);
        // Existing folders: resolved, so the path is seen to be outside.
        assert!(!covers(&t, &trusted.join("..").join("x")));
        // Missing folders: `..` cannot be resolved, so the path is never trusted.
        let escape = trusted
            .join("missing")
            .join("..")
            .join("..")
            .join("..")
            .join("x");
        assert!(!covers(&t, &escape));
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_out_of_the_folder_are_not_trusted() {
        let dir = tempfile::tempdir().unwrap();
        let trusted = dir.path().join("trusted");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&trusted).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, trusted.join("link")).unwrap();
        let t = list(&trusted);
        assert!(!covers(&t, &trusted.join("link").join("new")));
    }
}
