// SPDX-License-Identifier: GPL-3.0-or-later
//! GitHub, through the GitHub CLI (`gh`) on this device: it holds the user's login (in the
//! system's keychain or its own config), so Termwire never sees a token. Repositories on
//! servers use it too: their remotes name the GitHub repository, and the API does not care
//! where the clone is.
//!
//! Only `gh api` (REST, and GraphQL for reads that would take many REST calls) and
//! `gh auth status` run, with fixed arguments and fixed queries: the UI asks for typed
//! operations, never for an endpoint or a query of its own. Hosts and names are checked before
//! they become part of a path.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

use crate::error::{CmdError, CmdResult, ErrorCode};

pub mod account;
pub mod create;
pub mod pulls;
pub mod review;

/// How long one call of `gh` may take.
const TIMEOUT: Duration = Duration::from_mins(1);
/// The most `gh` may print (larger answers are cut off and refused).
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const MAX_STDERR: usize = 64 * 1024;

/// Variables of this process (and the login shell) that would point `gh` elsewhere than asked.
const UNSET_ENV: &[&str] = &[
    "GH_HOST",
    "GH_REPO",
    "GH_DEBUG",
    "DEBUG",
    "GH_BROWSER",
    "BROWSER",
];

/// What `gh` runs with on top of the user's environment: never a prompt, a pager, colours or
/// update notices.
const GH_ENV: &[(&str, &str)] = &[
    ("GH_PROMPT_DISABLED", "1"),
    ("GH_NO_UPDATE_NOTIFIER", "1"),
    ("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1"),
    ("GH_SPINNER_DISABLED", "1"),
    ("GH_PAGER", "cat"),
    ("PAGER", "cat"),
    ("NO_COLOR", "1"),
    ("CLICOLOR", "0"),
];

/// The GitHub CLI on this device.
pub(crate) struct Gh {
    path: PathBuf,
}

/// What a run of `gh` printed.
pub(crate) struct GhOutput {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl GhOutput {
    fn stderr_text(&self) -> String {
        String::from_utf8_lossy(&self.stderr).trim().to_owned()
    }
}

/// Where `gh` is: the login shell's `PATH`, Termwire's, the usual install folders.
fn find_gh() -> Option<PathBuf> {
    if cfg!(mobile) {
        return None;
    }
    let name = if cfg!(windows) { "gh.exe" } else { "gh" };
    let mut dirs = crate::shell_env::search_path();
    if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(var) {
                let base = PathBuf::from(base);
                dirs.push(base.join("GitHub CLI"));
                dirs.push(base.join("Programs").join("GitHub CLI"));
            }
        }
        if let Some(home) = dirs::home_dir() {
            dirs.push(home.join("scoop").join("shims"));
        }
    } else {
        dirs.push(PathBuf::from("/home/linuxbrew/.linuxbrew/bin"));
    }
    dirs.into_iter()
        .filter(|d| d.is_absolute())
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

/// [`find_gh`] off the async runtime: it may wait for the login shell's environment.
async fn locate_gh() -> Option<PathBuf> {
    tauri::async_runtime::spawn_blocking(find_gh)
        .await
        .ok()
        .flatten()
}

/// The GitHub CLI, or an error saying it is not installed.
pub(crate) async fn gh() -> CmdResult<Gh> {
    locate_gh().await.map(|path| Gh { path }).ok_or_else(|| {
        CmdError::new(
            ErrorCode::Unsupported,
            "The GitHub CLI (gh) is not installed on this device",
        )
    })
}

/// A GitHub host name, as `gh` knows hosts (`github.com`, an Enterprise server).
pub(crate) fn check_host(host: &str) -> CmdResult<&str> {
    let ok = !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && !host.starts_with(['.', '-'])
        && !host.contains("..");
    if ok {
        Ok(host)
    } else {
        Err(CmdError::invalid(format!("not a GitHub host: {host}")))
    }
}

/// An owner or repository name (letters, digits, `.`, `-`, `_`).
pub(crate) fn check_name(name: &str) -> CmdResult<&str> {
    let ok = !name.is_empty()
        && name.len() <= 100
        && name != "."
        && name != ".."
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    if ok {
        Ok(name)
    } else {
        Err(CmdError::invalid(format!("not a GitHub name: {name}")))
    }
}

async fn read_capped(mut r: impl tokio::io::AsyncRead + Unpin, max: usize) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match r.read(&mut buf).await {
            Ok(0) | Err(_) => return (out, false),
            Ok(n) if out.len() + n > max => return (out, true),
            Ok(n) => out.extend_from_slice(&buf[..n]),
        }
    }
}

/// The environment `gh` runs with: the user's (its login, proxy and config live there).
async fn gh_env() -> Vec<(String, String)> {
    let shell = tokio::task::spawn_blocking(crate::shell_env::vars)
        .await
        .unwrap_or_default();
    let mut env: Vec<(String, String)> = Vec::new();
    for (k, v) in std::env::vars().chain(shell) {
        if UNSET_ENV.contains(&k.as_str()) {
            continue;
        }
        env.retain(|(e, _)| *e != k);
        env.push((k, v));
    }
    env
}

impl Gh {
    /// Runs `gh` with `args` (and `input` on its standard input).
    pub(crate) async fn run(&self, args: &[&str], input: Option<&[u8]>) -> CmdResult<GhOutput> {
        let mut cmd = tokio::process::Command::new(&self.path);
        cmd.args(args)
            .env_clear()
            .envs(gh_env().await)
            .envs(GH_ENV.iter().copied())
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(home) = dirs::home_dir() {
            cmd.current_dir(home);
        }
        #[cfg(windows)]
        {
            // No console window flashing up.
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| CmdError::internal(format!("gh: {e}")))?;
        let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
            return Err(CmdError::internal("gh has no output streams"));
        };
        let stdin = child.stdin.take();
        let run = async {
            let write = async move {
                if let (Some(mut w), Some(data)) = (stdin, input) {
                    let _ = w.write_all(data).await;
                    let _ = w.shutdown().await;
                }
            };
            let ((), (out, cut), (err, _)) = tokio::join!(
                write,
                read_capped(stdout, MAX_OUTPUT),
                read_capped(stderr, MAX_STDERR)
            );
            if cut {
                let _ = child.start_kill();
                return Err(CmdError::internal("GitHub's answer is too large"));
            }
            let status = child.wait().await.ok();
            Ok(GhOutput {
                code: status.and_then(|s| s.code()),
                stdout: out,
                stderr: err,
            })
        };
        tokio::time::timeout(TIMEOUT, run)
            .await
            .map_err(|_| CmdError::new(ErrorCode::Timeout, "GitHub took too long to answer"))?
    }

    /// Calls the REST API of `host`: `method` on `path` (no leading `/`), with `body` as JSON.
    pub(crate) async fn api<T: DeserializeOwned>(
        &self,
        host: &str,
        method: &str,
        path: &str,
        body: Option<&serde_json::Value>,
    ) -> CmdResult<T> {
        let out = self.api_raw(host, method, path, JSON, body).await?;
        serde_json::from_slice(&out)
            .map_err(|e| CmdError::internal(format!("GitHub's answer was not understood: {e}")))
    }

    /// [`Gh::api`], with the answer as it came in the media type `accept` (empty for
    /// `204 No Content`).
    pub(crate) async fn api_raw(
        &self,
        host: &str,
        method: &str,
        path: &str,
        accept: &str,
        body: Option<&serde_json::Value>,
    ) -> CmdResult<Vec<u8>> {
        check_host(host)?;
        let accept = format!("Accept: {accept}");
        let mut args = vec![
            "api",
            "--hostname",
            host,
            "--method",
            method,
            "-H",
            &accept,
            "-H",
            API_VERSION,
            path,
        ];
        let input = body.map(serde_json::Value::to_string);
        if input.is_some() {
            args.extend(["--input", "-"]);
        }
        let out = self.run(&args, input.as_deref().map(str::as_bytes)).await?;
        if out.code == Some(0) {
            return Ok(out.stdout);
        }
        Err(api_error(host, &out))
    }

    /// Runs the GraphQL `query` (one of this crate's own) on `host` with `variables`, and reads
    /// its `data`.
    pub(crate) async fn graphql<T: DeserializeOwned>(
        &self,
        host: &str,
        query: &str,
        variables: serde_json::Value,
    ) -> CmdResult<T> {
        check_host(host)?;
        let body = serde_json::json!({ "query": query, "variables": variables }).to_string();
        let args = ["api", "graphql", "--hostname", host, "--input", "-"];
        let out = self.run(&args, Some(body.as_bytes())).await?;
        // GitHub answers errors in the query (a missing repository…) with `errors` next to
        // the `data` it could read; `gh` then exits with 1.
        if let Ok(answer) = serde_json::from_slice::<GraphQlAnswer<T>>(&out.stdout) {
            if let Some(e) = answer.errors.first() {
                return Err(graphql_error(e));
            }
            if let Some(data) = answer.data {
                return Ok(data);
            }
        }
        if out.code == Some(0) {
            return Err(CmdError::internal("GitHub's answer was not understood"));
        }
        Err(api_error(host, &out))
    }
}

/// The media type of the REST API's JSON.
pub(crate) const JSON: &str = "application/vnd.github+json";
/// The media type of a file's contents as they are.
pub(crate) const RAW: &str = "application/vnd.github.raw";
const API_VERSION: &str = "X-GitHub-Api-Version: 2022-11-28";

#[derive(Deserialize)]
#[serde(bound = "T: DeserializeOwned")]
struct GraphQlAnswer<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<GraphQlError>,
}

#[derive(Deserialize)]
struct GraphQlError {
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    message: String,
}

fn graphql_error(e: &GraphQlError) -> CmdError {
    let code = match e.kind.as_str() {
        "NOT_FOUND" => ErrorCode::NotFound,
        "FORBIDDEN" | "UNPROCESSABLE" => ErrorCode::Invalid,
        "RATE_LIMITED" => ErrorCode::Network,
        _ => ErrorCode::Internal,
    };
    CmdError::new(code, e.message.clone())
}

/// `segment` for a URL path: everything but unreserved characters percent-encoded.
pub(crate) fn encode_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for b in segment.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// A path in a repository for a URL path: each part encoded, `/` kept. Refuses `.`/`..`
/// parts and empty paths, which would point elsewhere.
pub(crate) fn encode_repo_path(path: &str) -> CmdResult<String> {
    let parts: Vec<&str> = path.split('/').collect();
    if path.is_empty()
        || parts
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return Err(CmdError::invalid(format!(
            "not a path in a repository: {path}"
        )));
    }
    Ok(parts
        .iter()
        .map(|p| encode_segment(p))
        .collect::<Vec<_>>()
        .join("/"))
}

/// What GitHub says when a call fails (its JSON on standard output).
#[derive(Deserialize, Default)]
struct ApiFailure {
    #[serde(default)]
    message: String,
    #[serde(default)]
    errors: Vec<serde_json::Value>,
}

/// The error of a failed `gh api` call: not logged in, not found, refused…
fn api_error(host: &str, out: &GhOutput) -> CmdError {
    let stderr = out.stderr_text();
    let status = http_status(&stderr);
    // `gh` exits with 4 when it has no login for the host.
    if out.code == Some(4) || status == Some(401) {
        return CmdError::new(
            ErrorCode::Authentication,
            format!("Not logged in to {host}: run `gh auth login`"),
        );
    }
    let failure: ApiFailure = serde_json::from_slice(&out.stdout).unwrap_or_default();
    let details: Vec<String> = failure
        .errors
        .iter()
        .filter_map(|e| match e {
            serde_json::Value::String(s) => Some(s.clone()),
            serde_json::Value::Object(o) => {
                o.get("message").and_then(|m| m.as_str()).map(str::to_owned)
            }
            _ => None,
        })
        .collect();
    let mut message = if failure.message.is_empty() {
        stderr
            .lines()
            .next()
            .unwrap_or("gh failed")
            .trim_start_matches("gh: ")
            .to_owned()
    } else {
        failure.message
    };
    if !details.is_empty() {
        message = format!("{message}: {}", details.join("; "));
    }
    let code = match status {
        Some(404) => ErrorCode::NotFound,
        Some(409) => ErrorCode::Conflict,
        // Refused, not allowed (a pull request that cannot be merged), or not valid.
        Some(403 | 405 | 422) => ErrorCode::Invalid,
        Some(_) => ErrorCode::Network,
        None if stderr.contains("error connecting") || stderr.contains("dial tcp") => {
            ErrorCode::Network
        }
        None => ErrorCode::Internal,
    };
    CmdError::new(code, message)
}

/// The HTTP status `gh` reports on standard error (`gh: Not Found (HTTP 404)`).
fn http_status(stderr: &str) -> Option<u16> {
    let at = stderr.rfind("(HTTP ")?;
    stderr[at + 6..].get(..3)?.parse().ok()
}

// --- Status -------------------------------------------------------------------------------------

/// An account `gh` is logged in with.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubAccount {
    pub host: String,
    pub login: String,
    /// The account `gh` uses for this host.
    pub active: bool,
    /// The login works (its token is valid).
    pub ok: bool,
    /// How git talks to the host for this account: `https` or `ssh`.
    pub protocol: Option<String>,
}

/// Whether GitHub can be used here: the GitHub CLI and its logins.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubStatus {
    pub installed: bool,
    /// `gh`'s version (`2.89.0`).
    pub version: Option<String>,
    /// Too old to say who is logged in (before `gh auth status --json`).
    pub too_old: bool,
    pub accounts: Vec<GitHubAccount>,
}

#[derive(Deserialize)]
struct AuthStatus {
    hosts: std::collections::BTreeMap<String, Vec<AuthEntry>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthEntry {
    #[serde(default)]
    state: String,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    host: String,
    #[serde(default)]
    login: String,
    #[serde(default)]
    git_protocol: String,
}

/// The accounts in `gh auth status --json hosts`.
fn parse_accounts(json: &[u8]) -> Option<Vec<GitHubAccount>> {
    let status: AuthStatus = serde_json::from_slice(json).ok()?;
    let mut out = Vec::new();
    for (host, entries) in status.hosts {
        for e in entries {
            if e.login.is_empty() && e.state != "success" {
                // A token that does not work does not even say whose it is.
                continue;
            }
            out.push(GitHubAccount {
                host: if e.host.is_empty() {
                    host.clone()
                } else {
                    e.host
                },
                login: e.login,
                active: e.active,
                ok: e.state == "success",
                protocol: (!e.git_protocol.is_empty()).then_some(e.git_protocol),
            });
        }
    }
    Some(out)
}

/// `gh`'s version, from the first line of `gh --version` (`gh version 2.89.0 (2026-03-26)`).
fn parse_version(out: &str) -> Option<String> {
    let first = out.lines().next()?;
    let rest = first.strip_prefix("gh version ")?;
    Some(rest.split_whitespace().next()?.to_owned())
}

async fn status_of(gh: &Gh) -> CmdResult<GitHubStatus> {
    let version = gh.run(&["--version"], None).await?;
    let version = parse_version(&String::from_utf8_lossy(&version.stdout));
    let auth = gh.run(&["auth", "status", "--json", "hosts"], None).await?;
    let (accounts, too_old) = match parse_accounts(&auth.stdout) {
        Some(a) => (a, false),
        None if auth.stderr_text().contains("unknown flag") => (Vec::new(), true),
        None => (Vec::new(), false),
    };
    Ok(GitHubStatus {
        installed: true,
        version,
        too_old,
        accounts,
    })
}

/// Whether the GitHub CLI is installed, and who it is logged in as.
#[tauri::command]
#[specta::specta]
pub async fn github_status() -> CmdResult<GitHubStatus> {
    match locate_gh().await {
        Some(path) => status_of(&Gh { path }).await,
        None => Ok(GitHubStatus {
            installed: false,
            version: None,
            too_old: false,
            accounts: Vec::new(),
        }),
    }
}

/// A `gh` at `path` (the fake one the tests write: a shell script, so only on Unix).
#[cfg(all(test, unix))]
pub(crate) fn gh_at(path: &std::path::Path) -> Gh {
    Gh {
        path: path.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_accounts_without_tokens() {
        let json = br#"{"hosts":{
            "github.com":[
                {"state":"success","active":true,"host":"github.com","login":"you","tokenSource":"keyring","scopes":"repo","gitProtocol":"https"},
                {"state":"success","active":false,"host":"github.com","login":"work","tokenSource":"keyring","gitProtocol":"ssh"}
            ],
            "ghe.example.com":[
                {"state":"error","active":true,"host":"ghe.example.com","login":"me","tokenSource":"oauth_token","error":"bad credentials"},
                {"state":"error","active":false,"host":"ghe.example.com","login":"","tokenSource":"GH_TOKEN"}
            ]}}"#;
        let accounts = parse_accounts(json).expect("accounts");
        assert_eq!(
            accounts,
            vec![
                GitHubAccount {
                    host: "ghe.example.com".into(),
                    login: "me".into(),
                    active: true,
                    ok: false,
                    protocol: None,
                },
                GitHubAccount {
                    host: "github.com".into(),
                    login: "you".into(),
                    active: true,
                    ok: true,
                    protocol: Some("https".into()),
                },
                GitHubAccount {
                    host: "github.com".into(),
                    login: "work".into(),
                    active: false,
                    ok: true,
                    protocol: Some("ssh".into()),
                },
            ]
        );
        assert_eq!(parse_accounts(b"not json"), None);
    }

    #[test]
    fn reads_the_version() {
        assert_eq!(
            parse_version(
                "gh version 2.89.0 (2026-03-26)\nhttps://github.com/cli/cli/releases/tag/v2.89.0\n"
            ),
            Some("2.89.0".into())
        );
        assert_eq!(parse_version("something else"), None);
    }

    #[test]
    fn checks_hosts_and_names() {
        assert!(check_host("github.com").is_ok());
        assert!(check_host("ghe.example-corp.com").is_ok());
        for bad in ["", "github.com/x", "a..b", ".github.com", "host:22", "x y"] {
            assert!(check_host(bad).is_err(), "{bad}");
        }
        assert!(check_name("my-repo.rs_2").is_ok());
        for bad in ["", ".", "..", "a/b", "a b", "a?b"] {
            assert!(check_name(bad).is_err(), "{bad}");
        }
    }

    fn failed(code: i32, stdout: &str, stderr: &str) -> GhOutput {
        GhOutput {
            code: Some(code),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    #[test]
    fn reads_what_github_refused() {
        let e = api_error(
            "github.com",
            &failed(
                1,
                r#"{"message":"Not Found","status":"404"}"#,
                "gh: Not Found (HTTP 404)\n",
            ),
        );
        assert_eq!(
            (e.code, e.message.as_str()),
            (ErrorCode::NotFound, "Not Found")
        );

        let e = api_error(
            "github.com",
            &failed(
                1,
                r#"{"message":"Validation Failed","errors":[{"resource":"PullRequest","code":"custom","message":"A pull request already exists for you:feature."}]}"#,
                "gh: Validation Failed (HTTP 422)\n",
            ),
        );
        assert_eq!(e.code, ErrorCode::Invalid);
        assert_eq!(
            e.message,
            "Validation Failed: A pull request already exists for you:feature."
        );

        let e = api_error(
            "github.com",
            &failed(
                4,
                "",
                "To get started with GitHub CLI, please run:  gh auth login\n",
            ),
        );
        assert_eq!(e.code, ErrorCode::Authentication);
        let e = api_error(
            "github.com",
            &failed(1, "{}", "gh: Bad credentials (HTTP 401)\n"),
        );
        assert_eq!(e.code, ErrorCode::Authentication);
    }

    /// A fake `gh` that prints what the test wants.
    #[cfg(unix)]
    fn fake_gh(dir: &std::path::Path, script: &str) -> Gh {
        use std::os::unix::fs::PermissionsExt as _;
        let path = dir.join("gh");
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).expect("script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        gh_at(&path)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn calls_the_api_with_fixed_arguments_and_the_body_on_stdin() {
        let dir = tempfile::tempdir().expect("temp dir");
        let gh = fake_gh(
            dir.path(),
            r#"[ "$GH_PROMPT_DISABLED" = 1 ] || exit 9
body=$(cat)
printf '{"args":"%s","body":%s}' "$*" "$body""#,
        );
        #[derive(Deserialize)]
        struct Echo {
            args: String,
            body: serde_json::Value,
        }
        let echo: Echo = gh
            .api(
                "github.com",
                "POST",
                "repos/you/site/pulls",
                Some(&serde_json::json!({ "title": "A \"quoted\" title" })),
            )
            .await
            .expect("echo");
        assert_eq!(
            echo.args,
            "api --hostname github.com --method POST -H Accept: application/vnd.github+json -H X-GitHub-Api-Version: 2022-11-28 repos/you/site/pulls --input -"
        );
        assert_eq!(echo.body["title"], "A \"quoted\" title");
        assert!(
            gh.api::<serde_json::Value>("bad/host", "GET", "user", None)
                .await
                .is_err()
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reports_the_status_of_gh() {
        let dir = tempfile::tempdir().expect("temp dir");
        let gh = fake_gh(
            dir.path(),
            r#"case "$1" in
  --version) echo "gh version 2.40.1 (2023-12-13)";;
  auth) echo 'unknown flag: --json' >&2; exit 1;;
esac"#,
        );
        let s = status_of(&gh).await.expect("status");
        assert_eq!(s.version.as_deref(), Some("2.40.1"));
        assert!(s.too_old);
        assert!(s.accounts.is_empty());
    }
}
