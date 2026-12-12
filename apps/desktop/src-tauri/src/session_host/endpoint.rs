// SPDX-License-Identifier: GPL-3.0-or-later
//! Where session hosts listen, how they are found and started, and the access token.
//!
//! Each build has its own host, named by its [`tag`] (the app's version): an updated app starts
//! a host of its own for new terminals and finds the hosts of earlier builds, whose terminals
//! keep running until they end, by listing the endpoints.
//!
//! * Unix: a socket `<tag>.sock` (0600) in a directory only the user can enter (0700): in the
//!   per-user runtime directory (`$XDG_RUNTIME_DIR`) where there is one, else in the app data
//!   directory. Both ends check the other's user (`SO_PEERCRED` / `getpeereid`).
//! * Windows: a named pipe `\\.\pipe\<identifier>.session-host.<user SID>.<tag>` whose DACL
//!   admits only the current user (and SYSTEM), refusing remote clients; both ends check the
//!   other process's user.
//!
//! On top of that a client presents a random token, kept in a file only the user can read
//! (`session-host/token` in the app data directory).

use crate::agent::endpoint::{IDENTIFIER, hex, write_private};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The directory (in the app data directory) of the token, the hosts' logs and, on Windows,
/// the copies of the executable hosts run from.
pub const DIR: &str = "session-host";
const TOKEN_FILE: &str = "token";

/// This build's host: its app version (and `-dev` for development builds, which must not
/// share a host with an installed release of the same version).
pub fn tag() -> String {
    let version: String = env!("CARGO_PKG_VERSION")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(MAX_TAG - "-dev".len())
        .collect();
    if cfg!(debug_assertions) {
        format!("{version}-dev")
    } else {
        version
    }
}

/// Longest tag (a version with a pre-release part and `-dev`).
const MAX_TAG: usize = 32;

/// Whether `name` could be a tag (what [`tag`] makes).
fn is_tag(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_TAG
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

pub fn host_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(DIR)
}

/// The access token, created (random, readable only by the user) if there is none.
pub fn load_or_create_token(data_dir: &Path) -> io::Result<String> {
    match read_token(data_dir) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let dir = host_dir(data_dir);
            std::fs::create_dir_all(&dir)?;
            let mut raw = [0u8; 32];
            getrandom::fill(&mut raw).map_err(|e| io::Error::other(e.to_string()))?;
            let token = hex(&raw);
            write_private(&dir.join(TOKEN_FILE), token.as_bytes())?;
            Ok(token)
        }
        Err(e) => Err(e),
    }
}

pub fn read_token(data_dir: &Path) -> io::Result<String> {
    let t = std::fs::read_to_string(host_dir(data_dir).join(TOKEN_FILE))?;
    let t = t.trim().to_owned();
    if t.len() != 64 || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "corrupt session host token",
        ));
    }
    Ok(t)
}

/// Where a host listens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Endpoint {
    #[cfg(unix)]
    Socket(PathBuf),
    #[cfg(windows)]
    Pipe(String),
}

/// Unix socket paths are limited to ~104 bytes (`sun_path`).
#[cfg(unix)]
const MAX_SOCKET_PATH: usize = 100;

/// The directory the hosts' sockets are in (see the module docs).
#[cfg(unix)]
pub fn socket_dir(data_dir: &Path) -> PathBuf {
    // Room for the socket name of the longest tag.
    let fits = |d: &Path| d.as_os_str().len() + 1 + MAX_TAG + ".sock".len() <= MAX_SOCKET_PATH;
    if let Some(rt) = dirs::runtime_dir() {
        let d = rt.join(format!("{IDENTIFIER}.{DIR}"));
        if fits(&d) {
            return d;
        }
    }
    let d = host_dir(data_dir).join("run");
    if fits(&d) {
        return d;
    }
    PathBuf::from("/tmp").join(format!(
        "termwire-{}-{DIR}",
        crate::agent::endpoint::current_uid()
    ))
}

/// Makes sure the socket directory exists, is a directory of the current user and only the
/// current user can enter it.
#[cfg(unix)]
pub fn prepare_socket_dir(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _, PermissionsExt as _};
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    // Someone else may have made it first (in /tmp): checked, not trusted.
    let meta = std::fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.uid() != crate::agent::endpoint::current_uid() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is not a directory of the current user", dir.display()),
        ));
    }
    if meta.permissions().mode() & 0o077 != 0 {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The endpoint of the host with `tag`.
pub fn endpoint(data_dir: &Path, tag: &str) -> io::Result<Endpoint> {
    #[cfg(unix)]
    {
        Ok(Endpoint::Socket(
            socket_dir(data_dir).join(format!("{tag}.sock")),
        ))
    }
    #[cfg(windows)]
    {
        let _ = data_dir;
        Ok(Endpoint::Pipe(format!("{}{tag}", pipe_prefix()?)))
    }
}

/// `\\.\pipe\<identifier>.session-host.<SID>.`
#[cfg(windows)]
fn pipe_prefix() -> io::Result<String> {
    let sid = crate::agent::win_security::current_user_sid()?;
    Ok(format!(r"\\.\pipe\{IDENTIFIER}.{DIR}.{sid}."))
}

/// The hosts listening now, by tag.
pub fn discover(data_dir: &Path) -> Vec<(String, Endpoint)> {
    #[cfg(unix)]
    {
        sockets_in(&socket_dir(data_dir))
    }
    #[cfg(windows)]
    {
        let _ = data_dir;
        let Ok(prefix) = pipe_prefix() else {
            return Vec::new();
        };
        let short = prefix.trim_start_matches(r"\\.\pipe\").to_owned();
        let Ok(entries) = std::fs::read_dir(r"\\.\pipe\") else {
            return Vec::new();
        };
        let mut found: Vec<_> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let tag = name.strip_prefix(&short)?;
                is_tag(tag).then(|| (tag.to_owned(), Endpoint::Pipe(format!("{prefix}{tag}"))))
            })
            .collect();
        found.sort_by(|a, b| a.0.cmp(&b.0));
        found.dedup_by(|a, b| a.0 == b.0);
        found
    }
}

/// The hosts' sockets in `dir`, by tag.
#[cfg(unix)]
fn sockets_in(dir: &Path) -> Vec<(String, Endpoint)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let tag = name.strip_suffix(".sock")?;
            is_tag(tag).then(|| (tag.to_owned(), Endpoint::Socket(e.path())))
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

fn not_ours(what: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!("the session host {what} is served by another user; not connecting"),
    )
}

/// Connects to a host and says hello; the token is only sent to a host of the current user.
pub async fn connect(
    endpoint: &Endpoint,
    token: &str,
) -> Result<session_host::Client, session_host::ClientError> {
    let client = format!("termwire {}", env!("CARGO_PKG_VERSION"));
    match endpoint {
        #[cfg(unix)]
        Endpoint::Socket(path) => {
            crate::agent::endpoint::check_socket_owner(path)?;
            let stream = tokio::net::UnixStream::connect(path).await?;
            if stream.peer_cred()?.uid() != crate::agent::endpoint::current_uid() {
                return Err(not_ours("socket").into());
            }
            session_host::Client::connect(stream, token, &client).await
        }
        #[cfg(windows)]
        Endpoint::Pipe(name) => {
            use std::os::windows::io::AsRawHandle as _;
            use tokio::net::windows::named_pipe::ClientOptions;
            for _ in 0..20 {
                match ClientOptions::new().open(name) {
                    Ok(c) => {
                        return match crate::agent::win_security::served_by_current_user(
                            c.as_raw_handle(),
                        ) {
                            Ok(true) => session_host::Client::connect(c, token, &client).await,
                            _ => Err(not_ours("pipe").into()),
                        };
                    }
                    // ERROR_PIPE_BUSY: every instance is in use; the host creates a new one.
                    Err(e) if e.raw_os_error() == Some(231) => {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            Err(io::Error::other("the session host pipe stayed busy").into())
        }
    }
}

/// The program a host runs from: this executable; on Windows a copy of it named after the
/// tag (so installing an update can replace the app's own executable while a host runs);
/// in an AppImage the AppImage itself (its contents are only there while it runs).
fn host_program(data_dir: &Path) -> io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(appimage) = std::env::var_os("APPIMAGE").map(PathBuf::from)
        && appimage.is_file()
    {
        return Ok(appimage);
    }
    let exe = std::env::current_exe()?;
    if !cfg!(windows) {
        return Ok(exe);
    }
    let dir = host_dir(data_dir).join("bin");
    std::fs::create_dir_all(&dir)?;
    let name = format!("termwire-session-host-{}.exe", tag());
    let copy = dir.join(&name);
    let size = std::fs::metadata(&exe)?.len();
    if std::fs::metadata(&copy).map(|m| m.len()).ok() != Some(size) {
        let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
        std::fs::copy(&exe, &tmp)?;
        if let Err(e) = std::fs::rename(&tmp, &copy) {
            let _ = std::fs::remove_file(&tmp);
            // In use by a host of this build that runs already: it is the same program.
            if !copy.is_file() {
                return Err(e);
            }
        }
    }
    // Copies of earlier builds whose hosts have ended (a running one cannot be removed).
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let n = e.file_name();
            let n = n.to_string_lossy();
            if n != name && n.starts_with("termwire-session-host-") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    Ok(copy)
}

/// Starts this build's host, detached from the app: in a session (and process group) of its
/// own on Unix, so neither the app's end nor its terminal's hangup reaches it; on Windows as a
/// new process group without a console, out of the app's job where the job allows it.
pub fn spawn(data_dir: &Path) -> io::Result<()> {
    let program = host_program(data_dir)?;
    let mut cmd = std::process::Command::new(&program);
    cmd.arg(super::SUBCOMMAND)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // Not in the app's working directory, which may be on a disk that is to be unmounted.
    if let Some(home) = dirs::home_dir() {
        cmd.current_dir(home);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    let child = {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        let flags = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;
        cmd.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB);
        match cmd.spawn() {
            Ok(c) => c,
            // A job that does not allow breaking away: the host stays in it.
            Err(e) if e.raw_os_error() == Some(5) => {
                log::info!("the session host cannot leave the app's job");
                cmd.creation_flags(flags);
                cmd.spawn()?
            }
            Err(e) => return Err(e),
        }
    };
    #[cfg(not(windows))]
    let child = cmd.spawn()?;
    let mut child = child;
    log::info!("started a session host ({})", child.id());
    // Reaped once it exits (while the app runs).
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// How long a newly started host has to come up.
pub const START_TIMEOUT: Duration = Duration::from_secs(10);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_name_the_build() {
        let t = tag();
        assert!(is_tag(&t), "{t}");
        assert!(t.starts_with(env!("CARGO_PKG_VERSION")));
        assert!(!is_tag("../x"));
        assert!(!is_tag(""));
        assert!(!is_tag("a b"));
    }

    #[test]
    fn tokens_are_private_and_kept() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let a = load_or_create_token(dir.path()).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(a.len(), 64);
        assert_eq!(load_or_create_token(dir.path()).ok(), Some(a));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(host_dir(dir.path()).join(TOKEN_FILE))
                .map(|m| m.permissions().mode())
                .unwrap_or_default();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::write(host_dir(dir.path()).join(TOKEN_FILE), "short").unwrap_or_default();
        assert!(read_token(dir.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn socket_dirs_are_private_and_short() {
        use std::os::unix::fs::PermissionsExt as _;
        let long = PathBuf::from(format!("/home/{}/.local/share/x", "y".repeat(120)));
        assert!(
            socket_dir(&long)
                .join(format!("{}.sock", "t".repeat(MAX_TAG)))
                .as_os_str()
                .len()
                <= MAX_SOCKET_PATH
        );
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let d = dir.path().join("hosts");
        std::fs::create_dir(&d).unwrap_or_default();
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap_or_default();
        prepare_socket_dir(&d).unwrap_or_else(|e| panic!("{e}"));
        let mode = std::fs::metadata(&d)
            .map(|m| m.permissions().mode())
            .unwrap_or_default();
        assert_eq!(mode & 0o777, 0o700);
        // A file in its place is refused.
        let f = dir.path().join("file");
        std::fs::write(&f, b"").unwrap_or_default();
        assert!(prepare_socket_dir(&f).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn hosts_are_found_by_their_sockets() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        for name in [
            "0.11.0.sock",
            "0.12.0-dev.sock",
            "notes.txt",
            "bad name.sock",
        ] {
            std::fs::write(dir.path().join(name), b"").unwrap_or_default();
        }
        let tags: Vec<_> = sockets_in(dir.path()).into_iter().map(|(t, _)| t).collect();
        assert_eq!(tags, ["0.11.0", "0.12.0-dev"]);
    }
}
