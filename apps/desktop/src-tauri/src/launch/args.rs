// SPDX-License-Identifier: GPL-3.0-or-later
//! The command line of a terminal emulator, as file managers, `xdg-terminal-exec`,
//! `x-terminal-emulator` and URL handlers call it:
//!
//! ```text
//! termwire [-e|--command|-x|-- <program> [args…]] [--working-directory <dir>] [--title <t>]
//! termwire ssh://user@host:port
//! termwire --ssh-url ssh://user@host:port   (Windows link handler: nothing else allowed)
//! termwire <directory>
//! termwire <file>[:line[:column]]…           (opens in the editor; never runs anything)
//! termwire open [--wait-marker <marker>] <file>[:line[:column]]…
//! ```
//!
//! `termwire --wait <file>…` is handled before the app starts (see [`super::wait`]): it starts
//! `termwire open --wait-marker <marker> <file>…` and waits for the marker to go away.
//!
//! Arguments of a second launch are forwarded to the running app by another process and are
//! untrusted: everything is length-limited, and `ssh://` URLs only ever connect.

use super::ssh_url;
use super::types::LaunchRequest;
use std::path::{Path, PathBuf};

/// Most arguments accepted (including the program name).
pub const MAX_ARGS: usize = 256;
/// Longest single argument, in bytes.
pub const MAX_ARG_LEN: usize = 8 * 1024;
/// Longest command line, in bytes.
pub const MAX_TOTAL_LEN: usize = 64 * 1024;
/// Longest working directory, in bytes.
pub const MAX_PATH_LEN: usize = 4096;
/// Longest tab title, in characters.
const MAX_TITLE_CHARS: usize = 256;

/// Why a command line was rejected.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ArgError {
    #[error("too many arguments")]
    TooMany,
    #[error("an argument is too long")]
    TooLong,
    #[error("an argument contains a NUL character")]
    Nul,
    #[error("{0} needs a value")]
    MissingValue(&'static str),
    #[error("unterminated quote in the command")]
    Quote,
    #[error("{0}")]
    SshUrl(String),
    #[error("an ssh:// link cannot be combined with other arguments")]
    SshUrlWithOthers,
}

/// Marks the single `ssh://` URL the Windows link handler passes (`termwire --ssh-url "%1"`).
pub const SSH_URL_FLAG: &str = "--ssh-url";

/// Checks the size of a command line before anything else looks at it.
pub fn check_limits(argv: &[String], cwd: &str) -> Result<(), ArgError> {
    if argv.len() > MAX_ARGS {
        return Err(ArgError::TooMany);
    }
    let mut total = cwd.len();
    for a in argv {
        if a.len() > MAX_ARG_LEN {
            return Err(ArgError::TooLong);
        }
        if a.contains('\0') {
            return Err(ArgError::Nul);
        }
        total += a.len();
    }
    if total > MAX_TOTAL_LEN || cwd.len() > MAX_PATH_LEN {
        return Err(ArgError::TooLong);
    }
    if cwd.contains('\0') {
        return Err(ArgError::Nul);
    }
    Ok(())
}

/// Parses a full command line (`argv[0]` is the program itself). Relative paths are resolved
/// against `cwd`, the directory the command was run in.
pub fn parse(argv: &[String], cwd: &str) -> Result<Vec<LaunchRequest>, ArgError> {
    check_limits(argv, cwd)?;
    // A link handler's URL is the only argument; a URL with quotes in it must not be able to
    // add options (`ssh://x" -e cmd.exe`).
    if argv.get(1).map(String::as_str) == Some(SSH_URL_FLAG) {
        return match &argv[2..] {
            [url] if ssh_url::is_ssh_url(url) => {
                Ok(vec![ssh_url::parse(url).map_err(ArgError::SshUrl)?])
            }
            _ => Err(ArgError::SshUrlWithOthers),
        };
    }
    let base = Path::new(cwd);
    if argv.get(1).map(String::as_str) == Some("open") {
        return Ok(open_subcommand(base, &argv[2..]));
    }
    let mut out = Vec::new();
    let mut command: Option<Vec<String>> = None;
    let mut dir: Option<PathBuf> = None;
    let mut title: Option<String> = None;
    let mut wants_local = false;
    let mut files: Vec<LaunchRequest> = Vec::new();
    let mut it = argv.iter().skip(1);
    while let Some(arg) = it.next() {
        let a = arg.as_str();
        if let Some(v) = a.strip_prefix("--working-directory=") {
            dir = Some(resolve(base, v));
            wants_local = true;
        } else if let Some(v) = a.strip_prefix("--title=") {
            title = Some(v.to_owned());
            wants_local = true;
        } else if let Some(v) = a.strip_prefix("--command=") {
            // gnome-terminal style: the whole command in one string.
            command = Some(split(v, cfg!(windows))?);
        } else {
            match a {
                // Everything after these is the command.
                "-e" | "--command" | "-x" | "--execute" | "--" => {
                    let rest: Vec<String> = it.by_ref().cloned().collect();
                    if rest.is_empty() {
                        return Err(ArgError::MissingValue("-e"));
                    }
                    command = Some(command_words(rest)?);
                }
                "--working-directory" | "--workdir" => {
                    let v = it
                        .next()
                        .ok_or(ArgError::MissingValue("--working-directory"))?;
                    dir = Some(resolve(base, v));
                    wants_local = true;
                }
                "--title" | "-T" => {
                    title = Some(it.next().ok_or(ArgError::MissingValue("--title"))?.clone());
                    wants_local = true;
                }
                SSH_URL_FLAG => return Err(ArgError::SshUrlWithOthers),
                s if ssh_url::is_ssh_url(s) => {
                    out.push(ssh_url::parse(s).map_err(ArgError::SshUrl)?);
                }
                // macOS adds a process serial number when Finder starts an app.
                s if s.starts_with("-psn_") => {}
                s if s.starts_with('-') => log::debug!("ignoring unknown option {s}"),
                s => {
                    let raw = file_url_path(s).unwrap_or_else(|| s.to_owned());
                    let path = resolve(base, &raw);
                    if path.is_dir() {
                        dir.get_or_insert(path);
                        wants_local = true;
                    } else if let Some(open) = open_request(base, &raw, None) {
                        // A file opens in the editor (an "Open with" from the OS, or typed).
                        // It is never run.
                        files.push(open);
                    } else {
                        log::debug!("ignoring argument {s}: no such file or directory");
                    }
                }
            }
        }
    }
    if command.is_some() || wants_local {
        // Older Windows registrations pass the URL as `"%1"` without `--ssh-url`: a URL with a
        // quote could append `-e …`. No caller passes links and local options together.
        if !out.is_empty() {
            return Err(ArgError::SshUrlWithOthers);
        }
        let (program, args) = match command {
            Some(words) => {
                let mut words = words.into_iter();
                (words.next(), words.collect())
            }
            None => (None, Vec::new()),
        };
        out.insert(
            0,
            LaunchRequest::Local {
                program,
                args,
                cwd: dir
                    .filter(|d| d.is_dir())
                    .map(|d| d.to_string_lossy().into_owned()),
                title: title.as_deref().and_then(clean_title),
                confirm: false,
            },
        );
    }
    out.extend(files.into_iter().take(MAX_FILES));
    Ok(out)
}

/// Windows starts a command typed into Explorer's address bar, Run (Win+R) or a shell in the
/// folder it was typed in, but cannot pass that folder as an argument (App Paths take none).
/// So a launch without arguments opens a local tab in its working directory, unless that is
/// one of Termwire's own folders in `own_dirs` (Start menu and taskbar shortcuts start in the
/// program's folder, `pnpm dev` in the source folder) or inside the Windows folder (autostart
/// and services start in `System32`).
#[cfg_attr(
    not(any(windows, test)),
    expect(
        dead_code,
        reason = "only Windows launches without arguments; tested everywhere"
    )
)]
pub fn bare_launch(
    argv: &[String],
    cwd: &str,
    own_dirs: &[&str],
    system_dir: Option<&str>,
) -> Option<LaunchRequest> {
    if argv.len() != 1 || check_limits(argv, cwd).is_err() || cwd.is_empty() {
        return None;
    }
    let norm = |p: &str| {
        let p = p.replace('/', "\\").to_lowercase();
        let trimmed = p.trim_end_matches('\\');
        // Keep the root of a drive (`c:\`) or of a Unix path (`/`) distinguishable.
        if trimmed.is_empty() || trimmed.ends_with(':') {
            format!("{trimmed}\\")
        } else {
            trimmed.to_owned()
        }
    };
    let here = norm(cwd);
    if own_dirs.iter().any(|d| norm(d) == here) {
        return None;
    }
    if let Some(sys) = system_dir.map(norm)
        && (here == sys || here.starts_with(&format!("{}\\", sys.trim_end_matches('\\'))))
    {
        return None;
    }
    let dir: PathBuf = Path::new(cwd).components().collect();
    if !dir.is_dir() {
        return None;
    }
    Some(LaunchRequest::Local {
        program: None,
        args: Vec::new(),
        cwd: Some(dir.to_string_lossy().into_owned()),
        title: None,
        confirm: false,
    })
}

/// `-e` takes the command as separate words (`-e vim file`) or, as many `x-terminal-emulator`
/// callers pass it, as one string (`-e "vim file"`). A single word with spaces is split, unless
/// it names an existing file (`-e "/opt/My Tools/run"`).
fn command_words(rest: Vec<String>) -> Result<Vec<String>, ArgError> {
    match rest.as_slice() {
        [one] if one.trim().contains(char::is_whitespace) && !Path::new(one).exists() => {
            let words = split(one, cfg!(windows))?;
            if words.is_empty() {
                return Err(ArgError::MissingValue("-e"));
            }
            Ok(words)
        }
        [one] if one.trim().is_empty() => Err(ArgError::MissingValue("-e")),
        _ => Ok(rest),
    }
}

/// Splits a command string into words without running a shell: POSIX quoting (`'…'`, `"…"`,
/// backslash escapes), or on Windows only double quotes, as backslashes are path separators.
pub fn split(s: &str, windows: bool) -> Result<Vec<String>, ArgError> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' if !windows => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(x) => cur.push(x),
                        None => return Err(ArgError::Quote),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') if !windows => match chars.next() {
                            Some(x @ ('"' | '\\' | '$' | '`')) => cur.push(x),
                            Some(x) => {
                                cur.push('\\');
                                cur.push(x);
                            }
                            None => return Err(ArgError::Quote),
                        },
                        Some('\\') if chars.peek() == Some(&'"') => {
                            cur.push('"');
                            chars.next();
                        }
                        Some(x) => cur.push(x),
                        None => return Err(ArgError::Quote),
                    }
                }
            }
            '\\' if !windows => {
                in_word = true;
                if let Some(x) = chars.next() {
                    cur.push(x);
                }
            }
            '\\' if chars.peek() == Some(&'"') => {
                in_word = true;
                cur.push('"');
                chars.next();
            }
            c if c.is_whitespace() => {
                if in_word {
                    out.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            c => {
                in_word = true;
                cur.push(c);
            }
        }
    }
    if in_word {
        out.push(cur);
    }
    Ok(out)
}

/// `p` made absolute against `base`, without `.` components (Explorer passes `C:\dir\.` so a
/// trailing backslash cannot escape the closing quote).
/// `termwire open <file>[:line[:col]]…`: files and folders to open in the editor (at most 20;
/// names that do not exist are skipped).
/// Whether macOS runs `path` in a terminal when it is opened (Terminal.app's script types):
/// `.command`, `.tool` and `.sh`. Every other file opens in the editor.
#[cfg_attr(
    not(any(target_os = "macos", test)),
    expect(
        dead_code,
        reason = "macOS opens documents through Apple events; tested everywhere"
    )
)]
pub fn is_shell_script(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        ["command", "tool", "sh"]
            .iter()
            .any(|x| e.eq_ignore_ascii_case(x))
    })
}

/// Most files one command line opens.
const MAX_FILES: usize = 20;

/// Marks the wait marker of `termwire open` (see [`super::wait`]).
pub const WAIT_MARKER_FLAG: &str = "--wait-marker";

/// `termwire open [--wait-marker <marker>] <file>…`: files and folders for the editor.
fn open_subcommand(base: &Path, args: &[String]) -> Vec<LaunchRequest> {
    let mut wait = None;
    let mut paths = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == WAIT_MARKER_FLAG {
            wait = it.next().and_then(|m| super::wait::valid_marker(m));
        } else if !a.starts_with('-') {
            paths.push(a);
        }
    }
    paths
        .into_iter()
        .take(MAX_FILES)
        .filter_map(|a| {
            let raw = file_url_path(a).unwrap_or_else(|| a.clone());
            open_request(base, &raw, wait.clone())
        })
        .collect()
}

/// An editor request for `raw` (`path[:line[:column]]`) if that names something that exists.
fn open_request(base: &Path, raw: &str, wait: Option<String>) -> Option<LaunchRequest> {
    let (path, line, column) = split_position(base, raw);
    path.exists().then(|| LaunchRequest::Open {
        path: path.to_string_lossy().into_owned(),
        line,
        column,
        wait,
    })
}

/// A path with an optional `:line[:column]` suffix, unless a file with that very name exists.
fn split_position(base: &Path, raw: &str) -> (PathBuf, Option<u32>, Option<u32>) {
    let whole = resolve(base, raw);
    if whole.exists() {
        return (whole, None, None);
    }
    let mut parts = raw.rsplitn(3, ':');
    let last = parts.next().and_then(|s| s.parse::<u32>().ok());
    let middle = parts.next();
    let rest = parts.next();
    match (last, middle.and_then(|s| s.parse::<u32>().ok()), rest) {
        (Some(col), Some(line), Some(path)) => (resolve(base, path), Some(line), Some(col)),
        (Some(line), _, _) => {
            let path = raw.rsplit_once(':').map_or(raw, |(p, _)| p);
            (resolve(base, path), Some(line), None)
        }
        _ => (whole, None, None),
    }
}

fn resolve(base: &Path, p: &str) -> PathBuf {
    let path = Path::new(p);
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    };
    path.components().collect()
}

/// The local path of a `file://` URL (`%U` in desktop entries may pass directories so).
fn file_url_path(s: &str) -> Option<String> {
    let rest = s
        .get(..7)
        .filter(|p| p.eq_ignore_ascii_case("file://"))
        .map(|_| &s[7..])?;
    // Only local files: `file:///path` or `file://localhost/path`.
    let path = rest
        .strip_prefix("localhost")
        .unwrap_or(rest)
        .strip_prefix('/')?;
    let decoded = percent_decode_lossless(path)?;
    if cfg!(windows) {
        // `file:///C:/Users` → `C:/Users`.
        Some(decoded)
    } else {
        Some(format!("/{decoded}"))
    }
}

fn percent_decode_lossless(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            out.push(u8::from_str_radix(s.get(i + 1..i + 3)?, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok().filter(|p| !p.contains('\0'))
}

/// A tab title without control characters, at most [`MAX_TITLE_CHARS`] long.
fn clean_title(t: &str) -> Option<String> {
    let t: String = t
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITLE_CHARS)
        .collect();
    let t = t.trim();
    (!t.is_empty()).then(|| t.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_takes_existing_files_with_positions() {
        let d = tempfile::tempdir().expect("tmp");
        let dir = d.path().to_string_lossy().into_owned();
        std::fs::write(d.path().join("a.rs"), "x").expect("w");
        std::fs::create_dir(d.path().join("sub")).expect("mkdir");
        let got = parse(
            &argv(&["open", "a.rs:12:5", "sub", "missing.txt", "a.rs:3"]),
            &dir,
        )
        .expect("parse");
        let file = d.path().join("a.rs").to_string_lossy().into_owned();
        assert_eq!(
            got,
            vec![
                LaunchRequest::Open {
                    path: file.clone(),
                    line: Some(12),
                    column: Some(5),
                    wait: None,
                },
                LaunchRequest::Open {
                    path: d.path().join("sub").to_string_lossy().into_owned(),
                    line: None,
                    column: None,
                    wait: None,
                },
                LaunchRequest::Open {
                    path: file,
                    line: Some(3),
                    column: None,
                    wait: None,
                },
            ]
        );
    }

    #[test]
    fn only_terminal_script_types_run() {
        assert!(is_shell_script(Path::new("/x/build.command")));
        assert!(is_shell_script(Path::new("/x/deploy.SH")));
        assert!(!is_shell_script(Path::new("/x/notes.md")));
        assert!(!is_shell_script(Path::new("/x/Makefile")));
    }

    #[test]
    fn open_carries_a_valid_wait_marker_only() {
        let d = tempfile::tempdir().expect("tmp");
        let dir = d.path().to_string_lossy().into_owned();
        std::fs::write(d.path().join("MSG"), "x").expect("w");
        let marker = std::env::temp_dir().join("termwire-wait-argstest0001");
        std::fs::write(&marker, "").expect("marker");
        let m = marker.to_string_lossy().into_owned();
        let got = parse(&argv(&["open", "--wait-marker", &m, "MSG"]), &dir).expect("parse");
        assert!(matches!(&got[..], [LaunchRequest::Open { wait: Some(w), .. }] if *w == m));
        // Not a marker: the file still opens, nothing waits on it.
        let bogus = d.path().join("MSG").to_string_lossy().into_owned();
        let got = parse(&argv(&["open", "--wait-marker", &bogus, "MSG"]), &dir).expect("parse");
        assert!(matches!(&got[..], [LaunchRequest::Open { wait: None, .. }]));
        std::fs::remove_file(&marker).expect("rm");
    }

    fn argv(args: &[&str]) -> Vec<String> {
        std::iter::once("termwire")
            .chain(args.iter().copied())
            .map(str::to_owned)
            .collect()
    }

    /// The temporary directory, normalized like parsed paths.
    fn tmp() -> String {
        tmp_joined(".")
    }

    fn run(args: &[&str]) -> Vec<LaunchRequest> {
        parse(&argv(args), &tmp()).unwrap_or_else(|e| panic!("{args:?}: {e}"))
    }

    fn local(
        program: Option<&str>,
        args: &[&str],
        cwd: Option<&str>,
        title: Option<&str>,
    ) -> LaunchRequest {
        LaunchRequest::Local {
            program: program.map(Into::into),
            args: args.iter().map(|a| (*a).to_owned()).collect(),
            cwd: cwd.map(Into::into),
            title: title.map(Into::into),
            confirm: false,
        }
    }

    #[test]
    fn no_arguments_open_nothing() {
        assert!(run(&[]).is_empty());
        assert!(run(&["-psn_0_12345"]).is_empty());
        assert!(run(&["--unknown-flag"]).is_empty());
    }

    #[test]
    fn dash_e_takes_the_rest_as_words() {
        assert_eq!(
            run(&["-e", "vim", "a b.txt"]),
            [local(Some("vim"), &["a b.txt"], None, None)]
        );
        assert_eq!(
            run(&["--command", "htop"]),
            [local(Some("htop"), &[], None, None)]
        );
        assert_eq!(
            run(&["-x", "ls", "-la", "--title", "x"]),
            [local(Some("ls"), &["-la", "--title", "x"], None, None)]
        );
        assert_eq!(
            run(&["--", "top", "-d", "1"]),
            [local(Some("top"), &["-d", "1"], None, None)]
        );
    }

    #[test]
    fn dash_e_splits_a_single_command_string() {
        assert_eq!(
            run(&["-e", "vim '/tmp/my file' +10"]),
            if cfg!(windows) {
                [local(
                    Some("vim"),
                    &["'/tmp/my", "file'", "+10"],
                    None,
                    None,
                )]
            } else {
                [local(Some("vim"), &["/tmp/my file", "+10"], None, None)]
            }
        );
        assert_eq!(
            run(&["--command=ssh -p 22 \"my host\""]),
            [local(Some("ssh"), &["-p", "22", "my host"], None, None)]
        );
        assert_eq!(
            parse(&argv(&["-e", "vim \"oops"]), &tmp()),
            Err(ArgError::Quote)
        );
        assert_eq!(
            parse(&argv(&["-e"]), &tmp()),
            Err(ArgError::MissingValue("-e"))
        );
        assert_eq!(
            parse(&argv(&["-e", "  "]), &tmp()),
            Err(ArgError::MissingValue("-e"))
        );
    }

    #[test]
    fn an_existing_path_with_spaces_is_not_split() {
        let dir = std::env::temp_dir().join("termwire args test dir");
        std::fs::create_dir_all(&dir).expect("create test dir");
        let p = dir.to_string_lossy().into_owned();
        assert_eq!(run(&["-e", &p]), [local(Some(&p), &[], None, None)]);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn working_directory_and_title() {
        let t = tmp();
        let want = local(None, &[], Some(&t), Some("Build"));
        assert_eq!(
            run(&["--working-directory", &t, "--title", "Build"]),
            vec![want.clone()]
        );
        assert_eq!(
            run(&[&format!("--working-directory={t}"), "--title=Build"]),
            vec![want.clone()]
        );
        assert_eq!(run(&["-T", "Build", &t]), [want]);
        // xdg-terminal-exec: options first, then the command.
        assert_eq!(
            run(&[
                "--working-directory=.",
                "--title=Logs",
                "-e",
                "tail",
                "-f",
                "x.log"
            ]),
            [local(
                Some("tail"),
                &["-f", "x.log"],
                Some(&tmp_joined(".")),
                Some("Logs")
            )]
        );
        // A directory that does not exist is dropped; the tab still opens.
        assert_eq!(
            run(&["--working-directory", "/definitely/not/here"]),
            [local(None, &[], None, None)]
        );
        assert_eq!(
            parse(&argv(&["--working-directory"]), &tmp()),
            Err(ArgError::MissingValue("--working-directory"))
        );
        assert_eq!(
            parse(&argv(&["--title"]), &tmp()),
            Err(ArgError::MissingValue("--title"))
        );
    }

    fn tmp_joined(p: &str) -> String {
        std::env::temp_dir()
            .join(p)
            .components()
            .collect::<PathBuf>()
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn titles_are_cleaned() {
        assert_eq!(
            clean_title("  a\u{1b}]0;evil\u{7}b  "),
            Some("a]0;evilb".into())
        );
        assert_eq!(clean_title("\n\t"), None);
        assert_eq!(clean_title(&"x".repeat(1000)).map(|t| t.len()), Some(256));
    }

    #[test]
    fn a_bare_directory_opens_a_shell_there() {
        let t = tmp();
        assert_eq!(run(&[&t]), [local(None, &[], Some(&t), None)]);
        // Relative to where the command ran.
        assert_eq!(
            run(&["."]),
            [local(None, &[], Some(&tmp_joined(".")), None)]
        );
        // Files are not run: they open in the editor.
        let file = std::env::temp_dir().join("termwire-args-test.sh");
        std::fs::write(&file, "echo hi").expect("write test file");
        let path = file.to_string_lossy().into_owned();
        assert_eq!(
            run(&[&path]),
            [LaunchRequest::Open {
                path: path.clone(),
                line: None,
                column: None,
                wait: None,
            }]
        );
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn file_urls_name_directories() {
        let t = std::env::temp_dir();
        let url = if cfg!(windows) {
            format!(
                "file:///{}",
                t.to_string_lossy().replace('\\', "/").replace(' ', "%20")
            )
        } else {
            format!("file://{}", t.to_string_lossy().replace(' ', "%20"))
        };
        let reqs = run(&[&url]);
        assert_eq!(reqs.len(), 1, "{url}");
        assert!(matches!(
            &reqs[0],
            LaunchRequest::Local {
                cwd: Some(_),
                program: None,
                ..
            }
        ));
        assert_eq!(file_url_path("file://otherhost/x"), None);
        assert_eq!(file_url_path("file:///a%00b"), None);
        assert_eq!(file_url_path("http://x"), None);
    }

    #[test]
    fn ssh_urls_connect_and_nothing_more() {
        assert_eq!(
            run(&["ssh://me@example.com:2222/whoami"]),
            [LaunchRequest::Ssh {
                host: "example.com".into(),
                port: Some(2222),
                username: Some("me".into()),
            }]
        );
        assert!(matches!(
            parse(&argv(&["ssh://bad host"]), &tmp()),
            Err(ArgError::SshUrl(_))
        ));
        // A URL after -e is part of the command, run locally (that is what -e means).
        assert_eq!(
            run(&["-e", "ssh", "ssh://host"]),
            [local(Some("ssh"), &["ssh://host"], None, None)]
        );
        // A link never comes with local options: a quote in a URL passed as `"%1"` could
        // otherwise add `-e cmd.exe` (Windows splits the command line itself).
        for args in [
            &["--title", "t", "ssh://h"][..],
            &["ssh://x", "-e", "cmd.exe", "/c", "calc"],
            &["ssh://x", "--command=calc"],
            &["ssh://x", "--", "calc"],
            &["ssh://x", "--working-directory", "."],
        ] {
            assert_eq!(
                parse(&argv(args), &tmp()),
                Err(ArgError::SshUrlWithOthers),
                "{args:?}"
            );
        }
        // Several links are fine; each only connects.
        assert_eq!(run(&["ssh://a", "ssh://b"]).len(), 2);
    }

    #[test]
    fn the_link_handler_flag_takes_exactly_one_url() {
        assert_eq!(
            run(&[SSH_URL_FLAG, "ssh://h:22"]),
            [LaunchRequest::Ssh {
                host: "h".into(),
                port: Some(22),
                username: None,
            }]
        );
        for args in [
            &[SSH_URL_FLAG][..],
            &[SSH_URL_FLAG, "ssh://x", "-e", "cmd.exe"],
            &[SSH_URL_FLAG, "ssh://x", "ssh://y"],
            &[SSH_URL_FLAG, "-e", "cmd.exe"],
            &[SSH_URL_FLAG, "C:\\"],
            &["-T", "t", SSH_URL_FLAG, "ssh://x"],
        ] {
            assert_eq!(
                parse(&argv(args), &tmp()),
                Err(ArgError::SshUrlWithOthers),
                "{args:?}"
            );
        }
        assert!(matches!(
            parse(&argv(&[SSH_URL_FLAG, "ssh://bad host"]), &tmp()),
            Err(ArgError::SshUrl(_))
        ));
    }

    #[test]
    fn forwarded_command_lines_are_limited() {
        let many = vec!["a".to_owned(); MAX_ARGS + 1];
        assert_eq!(check_limits(&many, "/"), Err(ArgError::TooMany));
        let long = vec!["termwire".to_owned(), "a".repeat(MAX_ARG_LEN + 1)];
        assert_eq!(check_limits(&long, "/"), Err(ArgError::TooLong));
        let total = vec!["x".repeat(MAX_ARG_LEN); 9];
        assert_eq!(check_limits(&total, "/"), Err(ArgError::TooLong));
        assert_eq!(check_limits(&["a\0b".to_owned()], "/"), Err(ArgError::Nul));
        assert_eq!(
            check_limits(&[], &"d".repeat(MAX_PATH_LEN + 1)),
            Err(ArgError::TooLong)
        );
        assert_eq!(check_limits(&[], "/\0"), Err(ArgError::Nul));
        assert_eq!(check_limits(&argv(&["-e", "ls"]), "/"), Ok(()));
        assert_eq!(parse(&many, "/"), Err(ArgError::TooMany));
    }

    #[test]
    fn splits_posix_and_windows_command_strings() {
        assert_eq!(
            split(r#"a 'b c' "d \"e\" \$f \x" g\ h"#, false),
            Ok(vec![
                "a".into(),
                "b c".into(),
                r#"d "e" $f \x"#.into(),
                "g h".into()
            ])
        );
        assert_eq!(
            split(r#"C:\Tools\x.exe "C:\Program Files\y" a\"b"#, true),
            Ok(vec![
                r"C:\Tools\x.exe".into(),
                r"C:\Program Files\y".into(),
                r#"a"b"#.into()
            ])
        );
        assert_eq!(
            split(r#""say \"hi\"""#, true),
            Ok(vec![r#"say "hi""#.into()])
        );
        assert_eq!(split("  ", false), Ok(vec![]));
        assert_eq!(split("'open", false), Err(ArgError::Quote));
        assert_eq!(split("\"open", true), Err(ArgError::Quote));
        assert_eq!(split("''", false), Ok(vec![String::new()]));
    }

    #[test]
    fn a_bare_launch_opens_a_tab_in_its_folder() {
        let dir = tmp();
        let here = bare_launch(&argv(&[]), &dir, &[r"C:\Termwire"], Some(r"C:\Windows"));
        assert_eq!(
            here,
            Some(LaunchRequest::Local {
                program: None,
                args: Vec::new(),
                cwd: Some(dir.clone()),
                title: None,
                confirm: false,
            })
        );
        // Arguments are the regular command line's business.
        assert_eq!(bare_launch(&argv(&["-e", "htop"]), &dir, &[], None), None);
        assert_eq!(bare_launch(&argv(&[&dir]), &dir, &[], None), None);
        // A folder that does not exist (any more) opens nothing.
        assert_eq!(bare_launch(&argv(&[]), "/no/such/dir", &[], None), None);
        assert_eq!(bare_launch(&argv(&[]), "", &[], None), None);
    }

    #[test]
    fn shortcuts_and_system_launches_open_nothing() {
        let dir = tmp();
        // Start menu shortcuts start in Termwire's own folder (any case, any trailing slash).
        assert_eq!(
            bare_launch(
                &argv(&[]),
                &dir,
                &[&format!("{}/", dir.to_uppercase())],
                None
            ),
            None
        );
        // So does a development build, in its source folder (any of Termwire's own folders).
        assert_eq!(
            bare_launch(&argv(&[]), &dir, &[r"C:\Termwire", &dir], None),
            None
        );
        // Autostart and services start in System32.
        assert_eq!(bare_launch(&argv(&[]), &dir, &[], Some(&dir)), None);
        let parent = std::path::Path::new(&dir)
            .parent()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        assert_eq!(bare_launch(&argv(&[]), &dir, &[], Some(&parent)), None);
        // A sibling whose name merely starts like the Windows folder is not inside it.
        assert!(bare_launch(&argv(&[]), &dir, &[], Some(&format!("{dir}x"))).is_some());
        assert!(
            bare_launch(
                &argv(&[]),
                &dir,
                &[r"C:\Program Files\Termwire"],
                Some(r"C:\Windows")
            )
            .is_some()
        );
    }
}
