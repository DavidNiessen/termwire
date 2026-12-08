// SPDX-License-Identifier: GPL-3.0-or-later
//! Where the agent socket and its token live, shared by the app and the `mcp` relay.

use std::io;
use std::path::{Path, PathBuf};

use super::AgentClientConfig;

/// The app identifier from `tauri.conf.json` (the app data directory name).
pub const IDENTIFIER: &str = "dev.niessen.termwire";
pub const SETTINGS_FILE: &str = "agent.json";
pub const TOKEN_FILE: &str = "agent-token";
#[cfg(unix)]
const SOCKET_FILE: &str = "agent.sock";

/// The app data directory as Tauri computes it, for the relay (which runs without Tauri).
pub fn default_data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join(IDENTIFIER))
}

/// Unix socket paths are limited to ~104 bytes (`sun_path`).
#[cfg(unix)]
const MAX_SOCKET_PATH: usize = 100;

/// The agent socket: in the per-user runtime directory when there is one (Linux), else in the
/// app data directory, else (long paths) in a private per-user temporary directory.
#[cfg(unix)]
pub fn socket_path(data_dir: &Path) -> PathBuf {
    named_socket_path(data_dir, "agent", SOCKET_FILE)
}

/// A socket of the app named `name` (`<identifier>.<name>.sock` in the runtime directory) or
/// `file` (elsewhere), placed like [`socket_path`]. Prepare its directory with
/// [`prepare_socket_dir`].
#[cfg(unix)]
pub fn named_socket_path(data_dir: &Path, name: &str, file: &str) -> PathBuf {
    if let Some(rt) = dirs::runtime_dir() {
        let p = rt.join(format!("{IDENTIFIER}.{name}.sock"));
        if p.as_os_str().len() <= MAX_SOCKET_PATH {
            return p;
        }
    }
    let p = data_dir.join(file);
    if p.as_os_str().len() <= MAX_SOCKET_PATH {
        return p;
    }
    private_temp_dir(data_dir).join(file)
}

/// `$TMPDIR/termwire-<hash of the data dir>`; the short name keeps the socket path short.
#[cfg(unix)]
fn private_temp_dir(data_dir: &Path) -> PathBuf {
    use std::hash::{Hash as _, Hasher as _};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    data_dir.hash(&mut h);
    let base = std::env::temp_dir();
    let base = if base.as_os_str().len() > 60 {
        PathBuf::from("/tmp")
    } else {
        base
    };
    base.join(format!("termwire-{:012x}", h.finish() & 0xffff_ffff_ffff))
}

/// Makes sure the socket's directory exists and only the current user can enter it.
#[cfg(unix)]
pub fn prepare_socket_dir(data_dir: &Path, socket: &Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _, PermissionsExt as _};
    let Some(dir) = socket.parent() else {
        return Ok(());
    };
    if dir == data_dir || dirs::runtime_dir().is_some_and(|r| r == dir) {
        return Ok(());
    }
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    // In a shared temp directory someone else could have created it first: verify.
    let meta = std::fs::symlink_metadata(dir)?;
    let owner = std::fs::metadata(data_dir)?.uid();
    if !meta.is_dir() || meta.uid() != owner {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is not owned by the current user", dir.display()),
        ));
    }
    if meta.permissions().mode() & 0o077 != 0 {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The per-user named pipe, named after the user's SID (user names can be shared across
/// domains and lose characters when filtered). The name is not secret: the pipe's DACL and
/// the relay's check of the serving process protect it.
#[cfg(windows)]
pub fn pipe_name() -> io::Result<String> {
    let sid = super::win_security::current_user_sid()?;
    Ok(format!(r"\\.\pipe\{IDENTIFIER}.agent.{sid}"))
}

/// The relay sends the token only to a socket owned by the current user, in a directory
/// owned by the current user that others cannot write to.
#[cfg(unix)]
pub fn check_socket_owner(socket: &Path) -> io::Result<()> {
    use std::os::unix::fs::{FileTypeExt as _, MetadataExt as _};
    let uid = current_uid();
    let foreign = |p: &Path| {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{} is not owned by the current user; not connecting",
                p.display()
            ),
        )
    };
    if let Some(dir) = socket.parent() {
        let d = std::fs::symlink_metadata(dir)?;
        if !d.is_dir() || d.uid() != uid || d.mode() & 0o002 != 0 {
            return Err(foreign(dir));
        }
    }
    let s = std::fs::symlink_metadata(socket)?;
    if !s.file_type().is_socket() || s.uid() != uid {
        return Err(foreign(socket));
    }
    Ok(())
}

#[cfg(unix)]
pub fn current_uid() -> u32 {
    rustix::process::getuid().as_raw()
}

/// Writes a file only the current user can read.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        std::io::Write::write_all(&mut f, bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

/// Creates (or replaces) the access token.
pub fn create_token(data_dir: &Path) -> io::Result<String> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|e| io::Error::other(e.to_string()))?;
    let token = hex(&raw);
    write_private(&data_dir.join(TOKEN_FILE), token.as_bytes())?;
    Ok(token)
}

/// Reads the token, creating one if missing.
pub fn load_or_create_token(data_dir: &Path) -> io::Result<String> {
    match read_token(data_dir) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == io::ErrorKind::NotFound => create_token(data_dir),
        Err(e) => Err(e),
    }
}

pub fn read_token(data_dir: &Path) -> io::Result<String> {
    let t = std::fs::read_to_string(data_dir.join(TOKEN_FILE))?;
    let t = t.trim().to_owned();
    if t.len() != 64 || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "corrupt agent token",
        ));
    }
    Ok(t)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// Compares in constant time.
pub fn token_eq(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

/// Ready-to-paste setup for common MCP clients.
pub fn client_configs(exe: &str) -> Vec<AgentClientConfig> {
    let quoted = shell_quote(exe);
    let desktop = serde_json::json!({
        "mcpServers": { "termwire": { "command": exe, "args": ["mcp"] } }
    });
    let vscode = serde_json::json!({
        "servers": { "termwire": { "type": "stdio", "command": exe, "args": ["mcp"] } }
    });
    let pretty = |v: &serde_json::Value| serde_json::to_string_pretty(v).unwrap_or_default();
    vec![
        AgentClientConfig {
            client: "claude-code".into(),
            kind: "shell".into(),
            location: None,
            text: format!("claude mcp add --scope user termwire -- {quoted} mcp"),
        },
        AgentClientConfig {
            client: "claude-desktop".into(),
            kind: "json".into(),
            location: Some("claude_desktop_config.json".into()),
            text: pretty(&desktop),
        },
        AgentClientConfig {
            client: "cursor".into(),
            kind: "json".into(),
            location: Some("~/.cursor/mcp.json".into()),
            text: pretty(&desktop),
        },
        AgentClientConfig {
            client: "vscode".into(),
            kind: "json".into(),
            location: Some(".vscode/mcp.json".into()),
            text: pretty(&vscode),
        },
        AgentClientConfig {
            client: "codex".into(),
            kind: "shell".into(),
            location: None,
            text: format!("codex mcp add termwire -- {quoted} mcp"),
        },
        AgentClientConfig {
            client: "generic".into(),
            kind: "shell".into(),
            location: None,
            text: format!("{quoted} mcp"),
        },
    ]
}

fn shell_quote(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._-:\\".contains(c))
    {
        s.to_owned()
    } else if cfg!(windows) {
        format!("\"{s}\"")
    } else {
        format!("'{}'", s.replace('\'', r"'\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifier_matches_tauri_config() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap_or_default();
        assert_eq!(conf["identifier"], IDENTIFIER);
    }

    #[test]
    fn tokens_are_private_random_and_compared_in_constant_time() {
        let dir = std::env::temp_dir().join(format!("agent-token-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap_or_default();
        let a = load_or_create_token(&dir).unwrap_or_default();
        assert_eq!(a.len(), 64);
        assert_eq!(read_token(&dir).unwrap_or_default(), a);
        let b = create_token(&dir).unwrap_or_default();
        assert_ne!(a, b);
        assert!(token_eq(&b, &read_token(&dir).unwrap_or_default()));
        assert!(!token_eq(&a, &b));
        assert!(!token_eq(&a, &a[..10]));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(dir.join(TOKEN_FILE))
                .map(|m| m.permissions().mode())
                .unwrap_or_default();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn socket_paths_stay_short() {
        let long = PathBuf::from(format!(
            "/home/{}/.local/share/{IDENTIFIER}",
            "x".repeat(120)
        ));
        assert!(socket_path(&long).as_os_str().len() <= MAX_SOCKET_PATH);
        assert_eq!(socket_path(&long), socket_path(&long));
    }

    #[cfg(unix)]
    #[test]
    fn the_relay_only_trusts_its_own_sockets() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let path = dir.path().join(SOCKET_FILE);
        // Not there yet: the relay keeps waiting for the app.
        assert_eq!(
            check_socket_owner(&path).map_err(|e| e.kind()),
            Err(io::ErrorKind::NotFound)
        );
        let _listener =
            std::os::unix::net::UnixListener::bind(&path).unwrap_or_else(|e| panic!("{e}"));
        assert!(check_socket_owner(&path).is_ok());
        // A regular file (or anything else) in its place is refused.
        let other = dir.path().join("not-a-socket");
        std::fs::write(&other, b"").unwrap_or_default();
        assert_eq!(
            check_socket_owner(&other).map_err(|e| e.kind()),
            Err(io::ErrorKind::PermissionDenied)
        );
        // So is a directory everyone can write to.
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o777))
            .unwrap_or_default();
        assert_eq!(
            check_socket_owner(&path).map_err(|e| e.kind()),
            Err(io::ErrorKind::PermissionDenied)
        );
    }

    #[test]
    fn configs_quote_paths() {
        let c = client_configs("/Applications/Termwire Beta.app/Contents/MacOS/termwire");
        // cmd and PowerShell don't treat single quotes as quoting, so Windows uses double quotes.
        let expected = if cfg!(windows) {
            "-- \"/Applications/Termwire Beta.app/Contents/MacOS/termwire\" mcp"
        } else {
            "-- '/Applications/Termwire Beta.app/Contents/MacOS/termwire' mcp"
        };
        assert!(c[0].text.ends_with(expected), "{}", c[0].text);
        let json: serde_json::Value = serde_json::from_str(&c[1].text).unwrap_or_default();
        assert_eq!(json["mcpServers"]["termwire"]["args"][0], "mcp");
        assert_eq!(
            client_configs("/usr/bin/termwire")[5].text,
            "/usr/bin/termwire mcp"
        );
    }
}
