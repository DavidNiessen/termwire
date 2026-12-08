// SPDX-License-Identifier: GPL-3.0-or-later
//! Folders the user trusts: code from a project there may run on this device. Language servers
//! start only in them (they run build scripts and plugins), and git runs a repository's hooks
//! and filters (such as Git LFS) only there.
//!
//! The list is `trusted` in the device-only settings document `editor-lsp` (where it was kept
//! when only language servers used it); a folder covers its subfolders. Folders on servers are
//! never trusted.

use std::path::{Path, PathBuf};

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
    let path = comparable(path);
    trusted.iter().any(|t| {
        let t = Path::new(t);
        t.is_absolute() && path.starts_with(comparable(t))
    })
}

/// `path` as it is compared with trusted folders: canonical where it exists (symlinks resolved,
/// without Windows' `\\?\` prefix, which the trusted list never has), and in lower case on
/// Windows, whose paths ignore case.
fn comparable(path: &Path) -> PathBuf {
    let path = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if cfg!(windows) {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    } else {
        path
    }
}
