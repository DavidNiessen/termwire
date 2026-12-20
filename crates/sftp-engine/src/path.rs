// SPDX-License-Identifier: GPL-3.0-or-later
//! Path handling that never lets a (possibly malicious) entry name escape its directory.
//!
//! A server controls the names it returns from `READDIR`. A name such as `../../.bashrc`,
//! `/etc/passwd`, `..\\evil` or `C:evil` must never be joined into a local path, and names
//! containing `/` must never be joined into remote paths. Local joins go through
//! [`validate_name`] (plus platform rules), remote joins through [`validate_remote_name`]:
//! a remote file may legitimately be called `a\\b` or contain control characters, and must
//! still be listed, copied (and skipped where it cannot be stored locally) and deleted.

use crate::error::FsError;
use std::path::{Component, Path, PathBuf};

/// Checks that `name` is a single component of a remote (POSIX) path, as servers may
/// legitimately name files: not empty, `.` or `..`, without `/` or NUL. Such a name may
/// still be unsafe to store locally or to display; see [`validate_name`].
pub fn validate_remote_name(name: &str) -> Result<(), FsError> {
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\0']) {
        return Err(FsError::UnsafePath(name.to_owned()));
    }
    Ok(())
}

/// Checks that `name` is a single, plain path component on every platform, without control
/// or invisible formatting characters.
pub fn validate_name(name: &str) -> Result<(), FsError> {
    let bad = name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
        || name.chars().any(|c| c.is_control() || is_format_char(c));
    if bad {
        return Err(FsError::UnsafePath(name.to_owned()));
    }
    Ok(())
}

/// Unicode format characters (general category `Cf`): bidi overrides and isolates could
/// make `evil\u{202E}txt.exe` display as `evilexe.txt`, and invisible ones hide parts of a
/// name. The zero-width (non-)joiners stay allowed: emoji and some scripts need them and they
/// cannot reorder text.
fn is_format_char(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{0890}'..='\u{0891}'
            | '\u{08E2}'
            | '\u{180E}'
            | '\u{200B}'
            | '\u{200E}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{110BD}'
            | '\u{110CD}'
            | '\u{13430}'..='\u{1343F}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

/// Additional restrictions for names written to the local file system.
fn validate_local_name(name: &str) -> Result<(), FsError> {
    validate_name(name)?;
    if cfg!(windows)
        && (is_windows_device_name(name)
            || name.contains(':')
            || name.ends_with('.')
            || name.ends_with(' ')
            || name
                .chars()
                .any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*')))
    {
        return Err(FsError::UnsafePath(name.to_owned()));
    }
    // Belt and braces: the platform must see exactly one normal component.
    let mut comps = Path::new(name).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err(FsError::UnsafePath(name.to_owned())),
    }
}

/// Whether Windows maps `name` to a device (`NUL`, `COM1`, `CONIN$`, ...), with any
/// extension. Windows ignores trailing spaces and dots of the part before the extension, so
/// `NUL .txt` is a device too.
fn is_windows_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default();
    let stem = stem.trim_end_matches([' ', '.']).to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) {
        return true;
    }
    let Some(n) = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
    else {
        return false;
    };
    let mut chars = n.chars();
    matches!(
        (chars.next(), chars.next()),
        (Some('0'..='9' | '¹' | '²' | '³'), None)
    )
}

/// Joins an untrusted entry `name` to a local directory.
pub fn safe_local_join(base: &Path, name: &str) -> Result<PathBuf, FsError> {
    validate_local_name(name)?;
    Ok(base.join(name))
}

/// Joins an untrusted entry `name` to a remote (POSIX) directory.
pub fn remote_join(dir: &str, name: &str) -> Result<String, FsError> {
    validate_remote_name(name)?;
    Ok(if dir.is_empty() {
        name.to_owned()
    } else if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    })
}

/// Parent of a remote path (`/a/b` → `/a`, `/a` → `/`, `a` → `None`).
#[must_use]
pub fn remote_parent(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.rfind('/') {
        Some(0) => Some("/".to_owned()),
        Some(i) => Some(trimmed[..i].to_owned()),
        None => None,
    }
}

/// Last component of a remote path.
#[must_use]
pub fn remote_file_name(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    let name = trimmed.rsplit('/').next()?;
    (!name.is_empty() && name != "." && name != "..").then(|| name.to_owned())
}

/// `name (1).ext`, `name (2).ext`, … for "keep both" conflict resolution.
#[must_use]
pub fn numbered_name(name: &str, n: u32) -> String {
    // A leading dot is part of the stem (".bashrc" → ".bashrc (1)").
    let split = name.rfind('.').filter(|&i| i > 0);
    match split {
        Some(i) => format!("{} ({n}){}", &name[..i], &name[i..]),
        None => format!("{name} ({n})"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traversal_names_are_rejected() {
        let base = Path::new("/tmp/download");
        for evil in [
            "..",
            ".",
            "",
            "../../.bashrc",
            "a/../../b",
            "/etc/passwd",
            "nul\0byte",
        ] {
            assert!(safe_local_join(base, evil).is_err(), "{evil:?} accepted");
            assert!(
                remote_join("/srv", evil).is_err(),
                "{evil:?} accepted remotely"
            );
        }
        // Legal remote names that must not be stored locally (or shown unescaped).
        for odd in [
            "..\\..\\evil",
            "dir\\file",
            "line\nbreak",
            "evil\u{202E}txt.exe",
            "a\u{2066}b",
            "rtl\u{200F}mark",
            "zero\u{200B}width",
            "bom\u{FEFF}",
        ] {
            assert!(safe_local_join(base, odd).is_err(), "{odd:?} accepted");
            assert!(validate_name(odd).is_err(), "{odd:?} accepted");
            assert_eq!(
                remote_join("/srv", odd).expect("remote name"),
                format!("/srv/{odd}")
            );
        }
        assert_eq!(
            safe_local_join(base, "..hidden").expect("ok"),
            base.join("..hidden")
        );
        assert_eq!(
            safe_local_join(base, "a b.txt").expect("ok"),
            base.join("a b.txt")
        );
        // Emoji sequences (zero-width joiner) and non-Latin names are fine.
        for ok in ["\u{1F468}\u{200D}\u{1F469}.png", "файл.txt", "ملف.txt"] {
            assert!(remote_join("/srv", ok).is_ok(), "{ok:?} rejected");
        }
    }

    #[test]
    fn windows_device_names() {
        for dev in [
            "CON",
            "nul",
            "Aux.txt",
            "prn.tar.gz",
            "COM1",
            "lpt9.log",
            "COM¹",
            "lpt³.txt",
            "CONIN$",
            "conout$.x",
            "CLOCK$",
            "NUL .txt",
            "con..txt",
            "COM1 ",
        ] {
            assert!(is_windows_device_name(dev), "{dev:?} not reserved");
        }
        for ok in [
            "CONSOLE", "nul1", "COM10", "LPT", "COM", "xCON", "COM1x", "a.nul", "CON$", ".con",
        ] {
            assert!(!is_windows_device_name(ok), "{ok:?} reserved");
        }
    }

    #[test]
    fn remote_paths() {
        assert_eq!(remote_join("/", "a").expect("ok"), "/a");
        assert_eq!(remote_join("/a", "b").expect("ok"), "/a/b");
        assert_eq!(remote_join("", "b").expect("ok"), "b");
        assert_eq!(remote_parent("/a/b/").as_deref(), Some("/a"));
        assert_eq!(remote_parent("/a").as_deref(), Some("/"));
        assert_eq!(remote_parent("/"), None);
        assert_eq!(remote_file_name("/a/b.txt").as_deref(), Some("b.txt"));
        assert_eq!(remote_file_name("/"), None);
    }

    #[test]
    fn keep_both_names() {
        assert_eq!(numbered_name("file.txt", 1), "file (1).txt");
        assert_eq!(numbered_name("archive.tar.gz", 2), "archive.tar (2).gz");
        assert_eq!(numbered_name(".bashrc", 1), ".bashrc (1)");
        assert_eq!(numbered_name("dir", 3), "dir (3)");
    }
}
