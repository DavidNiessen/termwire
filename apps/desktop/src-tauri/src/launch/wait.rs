// SPDX-License-Identifier: GPL-3.0-or-later
//! `termwire --wait <file>…`: open files in the editor and return once they are closed, so
//! Termwire can be the editor of other programs (`git config core.editor "termwire --wait"`).
//!
//! The waiting process creates an empty marker file in the temp folder, starts
//! `termwire open --wait-marker <marker> <file>…` (which hands the files to the running app,
//! or becomes the app), and waits until the marker is gone. The app deletes the marker when
//! the last of those files is closed, or when the vault locks. Ctrl+C stops waiting.
//!
//! The marker's name is checked on both sides, so a command line cannot make the app delete
//! any other file.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// Prefix of every marker's file name; the rest is letters and digits.
pub const MARKER_PREFIX: &str = "termwire-wait-";

/// Whether `name` is the file name of a marker.
pub fn is_marker_name(name: &str) -> bool {
    name.strip_prefix(MARKER_PREFIX).is_some_and(|rest| {
        (8..=64).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric())
    })
}

/// `marker` if it names a marker file directly in this user's temp folder.
pub fn valid_marker(marker: &str) -> Option<String> {
    let path = Path::new(marker);
    let name = path.file_name()?.to_str()?;
    if !is_marker_name(name) {
        return None;
    }
    let dir = path.parent()?;
    let tmp = std::env::temp_dir();
    let same_dir = match (dir.canonicalize(), tmp.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => dir == tmp,
    };
    (same_dir && path.is_file()).then(|| marker.to_owned())
}

/// Whether the command line asks to wait: `termwire --wait …`, `termwire -w …` or
/// `termwire open --wait …`. Only there: `-w` later on belongs to something else
/// (`termwire -e grep -w foo`).
pub fn requested(argv: &[String]) -> bool {
    let flag = |a: Option<&String>| a.is_some_and(|a| a == "--wait" || a == "-w");
    match argv.get(1).map(String::as_str) {
        Some("open") => flag(argv.get(2)),
        _ => flag(argv.get(1)),
    }
}

/// The `termwire open …` arguments for a waiting command line: everything except the wait
/// flag (and a leading `open`), with the marker.
pub fn open_args(argv: &[String], marker: &Path) -> Vec<String> {
    let mut out = vec![
        "open".to_owned(),
        super::args::WAIT_MARKER_FLAG.to_owned(),
        marker.to_string_lossy().into_owned(),
    ];
    let mut rest = argv.iter().skip(1).peekable();
    if rest.peek().map(|a| a.as_str()) == Some("open") {
        rest.next();
    }
    out.extend(
        rest.filter(|a| !matches!(a.as_str(), "--wait" | "-w" | "--"))
            .cloned(),
    );
    out
}

/// A new marker file in the temp folder.
fn create_marker() -> std::io::Result<PathBuf> {
    let tmp = std::env::temp_dir();
    for _ in 0..8 {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let path = tmp.join(format!("{MARKER_PREFIX}{id}"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("could not create a wait marker"))
}

/// Markers of `termwire --wait` requests this app received, deleted when it quits (the
/// waiting programs carry on, as their files close).
#[derive(Default)]
pub struct PendingMarkers(parking_lot::Mutex<Vec<String>>);

impl PendingMarkers {
    pub fn add(&self, marker: &str) {
        let mut m = self.0.lock();
        if !m.iter().any(|x| x == marker) {
            m.push(marker.to_owned());
        }
    }

    /// Deletes every marker still there (app exit).
    pub fn release_all(&self) {
        for m in self.0.lock().drain(..) {
            if valid_marker(&m).is_some() {
                let _ = std::fs::remove_file(&m);
            }
        }
    }
}

/// Runs a waiting command line; returns the process exit code.
pub fn run(argv: &[String]) -> i32 {
    let marker = match create_marker() {
        Ok(m) => m,
        Err(e) => {
            eprintln!("termwire: {e}");
            return 1;
        }
    };
    let exe = match std::env::current_exe() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("termwire: {e}");
            let _ = std::fs::remove_file(&marker);
            return 1;
        }
    };
    // Nothing to wait for unless something opens: say so instead of waiting forever.
    let args = open_args(argv, &marker);
    let cwd = std::env::current_dir()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut full = vec!["termwire".to_owned()];
    full.extend(args.iter().cloned());
    let opens = super::args::parse(&full, &cwd).is_ok_and(|r| !r.is_empty());
    if !opens {
        eprintln!("termwire: no such file to open");
        let _ = std::fs::remove_file(&marker);
        return 1;
    }
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // If no Termwire is running, the child becomes the app: keep it out of this terminal's
    // process group, so closing the terminal (or Ctrl+C here) does not take the app with it.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("termwire: {e}");
            let _ = std::fs::remove_file(&marker);
            return 1;
        }
    };
    eprintln!("Waiting for the file to be closed in Termwire… (Ctrl+C to stop waiting)");
    let mut forwarded = false;
    loop {
        if !marker.exists() {
            return 0;
        }
        if !forwarded && let Ok(Some(status)) = child.try_wait() {
            // The files went to the running app (or the app exited). A failure means nothing
            // will ever delete the marker.
            if !status.success() {
                eprintln!("termwire: could not open the files ({status})");
                let _ = std::fs::remove_file(&marker);
                return 1;
            }
            forwarded = true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(a: &[&str]) -> Vec<String> {
        std::iter::once("termwire")
            .chain(a.iter().copied())
            .map(String::from)
            .collect()
    }

    #[test]
    fn wait_flag_is_found_before_the_files() {
        assert!(requested(&argv(&["--wait", "a.txt"])));
        assert!(requested(&argv(&["-w", "a.txt"])));
        assert!(requested(&argv(&["open", "--wait", "a.txt"])));
        assert!(!requested(&argv(&["a.txt"])));
        assert!(!requested(&argv(&["-e", "--", "--wait"])));
        // `-w` of a command run in a terminal tab.
        assert!(!requested(&argv(&["-e", "grep", "-w", "foo", "file.txt"])));
        assert!(!requested(&argv(&["a.txt", "-w"])));
    }

    #[test]
    fn open_arguments_carry_the_marker() {
        let m = Path::new("/tmp/termwire-wait-abcdefgh");
        assert_eq!(
            open_args(&argv(&["--wait", "COMMIT_EDITMSG"]), m),
            [
                "open",
                "--wait-marker",
                "/tmp/termwire-wait-abcdefgh",
                "COMMIT_EDITMSG"
            ]
        );
        assert_eq!(
            open_args(&argv(&["open", "-w", "a.rs:3", "b.rs"]), m),
            [
                "open",
                "--wait-marker",
                "/tmp/termwire-wait-abcdefgh",
                "a.rs:3",
                "b.rs"
            ]
        );
    }

    #[test]
    fn only_markers_in_the_temp_folder_count() {
        assert!(is_marker_name("termwire-wait-0123abcd"));
        assert!(!is_marker_name("termwire-wait-short"));
        assert!(!is_marker_name("termwire-wait-../../etc"));
        assert!(!is_marker_name(".bashrc"));
        let m = create_marker().expect("marker");
        let s = m.to_string_lossy().into_owned();
        assert_eq!(valid_marker(&s), Some(s.clone()));
        // Elsewhere, or missing: not a marker.
        let other = tempfile::tempdir().expect("tmp");
        let fake = other.path().join(m.file_name().expect("name"));
        std::fs::write(&fake, "").expect("write");
        assert_eq!(valid_marker(&fake.to_string_lossy()), None);
        std::fs::remove_file(&m).expect("rm");
        assert_eq!(valid_marker(&s), None);
    }
}
