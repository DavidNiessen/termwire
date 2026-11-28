// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal profiles: the local shells a new tab can start (Settings → Terminal → Profiles).
//!
//! The profiles live in the device-only settings document `terminalProfiles`, which the web UI
//! writes (`features/terminal/profiles.ts`). They name programs on this computer, so they are
//! never synced. The UI fills the document from [`detect_system`] the first time it needs it
//! and again when the user asks.

use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashSet;
use std::time::{Duration, Instant};
use term_intel::scripts::Shell;

/// What a profile starts, for its icon and for a few launch details (WSL, Git Bash).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProfileKind {
    /// Windows PowerShell 5.1 (`powershell.exe`).
    WindowsPowerShell,
    /// PowerShell 7 (`pwsh`).
    PowerShell,
    Cmd,
    GitBash,
    /// A WSL distribution (`wsl.exe -d <name>`).
    Wsl,
    /// Developer PowerShell for Visual Studio.
    DevPowerShell,
    /// Developer Command Prompt for Visual Studio.
    DevCmd,
    Bash,
    Zsh,
    Fish,
    /// Another POSIX shell (sh, dash, ksh, …).
    Sh,
    #[default]
    #[serde(other)]
    Custom,
}

/// An environment variable a profile sets (the same shape as a host's `SendEnv` variables).
pub use core_model::EnvVar;

/// A local shell a terminal tab can start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TerminalProfile {
    /// Stable id: derived from what was found for detected profiles, random for the user's.
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: ProfileKind,
    /// Program to run (absolute path or a name looked up on `PATH`).
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Directory to start in; empty or missing: the directory of the tab it is opened from,
    /// else the home directory.
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Vec<EnvVar>,
    /// Found on this computer (rather than added by the user).
    #[serde(default)]
    pub detected: bool,
    /// Left out of the new-tab menus.
    #[serde(default)]
    pub hidden: bool,
    /// Terminal theme for this profile's tabs; missing: the default terminal theme.
    #[serde(default)]
    pub theme: Option<String>,
}

/// Shells that accept `-l` to start as a login shell.
pub const LOGIN_SHELLS: &[&str] = &["bash", "zsh", "fish", "sh", "dash", "ksh", "mksh", "yash"];

/// `/etc/shells` entries that are not interactive shells.
const NOT_SHELLS: &[&str] = &[
    "nologin",
    "false",
    "true",
    "git-shell",
    "rbash",
    "screen",
    "tmux",
    "sync",
];

/// File name of `path` without directories, quotes and `.exe`, in lower case.
fn base_name(path: &str) -> String {
    let name = path
        .trim()
        .trim_matches('"')
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    match name.strip_suffix(".exe") {
        Some(stem) => stem.to_owned(),
        None => name,
    }
}

impl TerminalProfile {
    fn new(id: &str, name: &str, kind: ProfileKind, program: &str, args: &[&str]) -> Self {
        Self {
            id: id.to_owned(),
            name: name.to_owned(),
            kind,
            program: program.to_owned(),
            args: args.iter().map(|a| (*a).to_owned()).collect(),
            cwd: None,
            env: Vec::new(),
            detected: true,
            hidden: false,
            theme: None,
        }
    }

    /// Whether the profile starts a WSL distribution (its shell runs inside Linux).
    #[must_use]
    pub fn is_wsl(&self) -> bool {
        self.kind == ProfileKind::Wsl || base_name(&self.program) == "wsl"
    }

    /// The shell whose integration the app loads at start (none for WSL: its shell runs in
    /// Linux and cannot read the startup files written here; the UI loads it at the prompt).
    #[must_use]
    pub fn shell(&self) -> Option<Shell> {
        if self.is_wsl() {
            return None;
        }
        Shell::from_path(&self.program)
    }

    /// The shell's name for the AI's context (`powershell`, `bash`, …); `None` when unknown.
    #[must_use]
    pub fn shell_name(&self) -> Option<String> {
        if self.is_wsl() {
            return None;
        }
        if let Some(shell) = self.shell() {
            return Some(shell.name().to_owned());
        }
        let base = base_name(&self.program);
        (!base.is_empty()).then_some(base)
    }

    /// The WSL distribution a WSL profile starts (`-d <name>`; else the default one, named
    /// like the profile).
    #[must_use]
    pub fn wsl_distro(&self) -> Option<String> {
        if !self.is_wsl() {
            return None;
        }
        let named = self
            .args
            .iter()
            .position(|a| a == "-d" || a == "--distribution")
            .and_then(|i| self.args.get(i + 1));
        Some(named.unwrap_or(&self.name).clone())
    }

    /// The operating system the shell runs on, when it is not this computer's own.
    #[must_use]
    pub fn os_name(&self) -> Option<String> {
        self.wsl_distro().map(|d| format!("Linux (WSL {d})"))
    }
}

/// The device-only settings document `terminalProfiles` as the core reads it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfilesPrefs {
    #[serde(deserialize_with = "lenient_profiles")]
    pub profiles: Vec<TerminalProfile>,
    pub default_profile: Option<String>,
}

/// Reads the profiles that parse and skips the rest, so one broken entry does not lose all.
fn lenient_profiles<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<TerminalProfile>, D::Error> {
    let values = Option::<Vec<serde_json::Value>>::deserialize(d)
        .ok()
        .flatten()
        .unwrap_or_default();
    Ok(values
        .into_iter()
        .filter_map(|v| serde_json::from_value(v).ok())
        .collect())
}

impl ProfilesPrefs {
    /// The profile to start: `id` if it exists, else the default profile, else the first one
    /// that is not hidden. `None` means the system default shell.
    #[must_use]
    pub fn resolve(&self, id: Option<&str>) -> Option<&TerminalProfile> {
        let usable = || {
            self.profiles
                .iter()
                .filter(|p| !p.program.trim().is_empty())
        };
        id.and_then(|id| usable().find(|p| p.id == id))
            .or_else(|| {
                let d = self.default_profile.as_deref()?;
                usable().find(|p| p.id == d && !p.hidden)
            })
            .or_else(|| usable().find(|p| !p.hidden))
    }
}

/// Arguments that start `shell` with its integration loaded, given the profile's own
/// arguments and those of [`term_intel::scripts::local_launch`]. `None` when the profile's
/// arguments cannot be combined with the integration (the shell then starts without it).
#[must_use]
pub fn integrated_args(
    shell: Shell,
    profile_args: &[String],
    launch_args: Vec<String>,
) -> Option<Vec<String>> {
    match shell {
        // cmd's integration is its PROMPT variable.
        Shell::Cmd => Some(profile_args.to_vec()),
        Shell::PowerShell => {
            let is = |a: &str, names: &[&str]| names.iter().any(|n| a.eq_ignore_ascii_case(n));
            if profile_args
                .iter()
                .any(|a| is(a, &["-File", "-f", "-EncodedCommand", "-ec", "-e"]))
            {
                return None;
            }
            // The integration ends in `-NoLogo -NoExit -Command <load>`.
            let load = launch_args.last()?.clone();
            let mut out: Vec<String> = Vec::new();
            let mut command = None;
            for (i, a) in profile_args.iter().enumerate() {
                if is(a, &["-Command", "-c"]) {
                    // Everything after -Command is the command.
                    command = Some(profile_args[i + 1..].join(" "));
                    break;
                }
                if !is(a, &["-NoLogo", "-NoExit"]) {
                    out.push(a.clone());
                }
            }
            let load = match command.filter(|c| !c.trim().is_empty()) {
                Some(c) => format!("{c}; {load}"),
                None => load,
            };
            out.extend(["-NoLogo", "-NoExit", "-Command"].map(str::to_owned));
            out.push(load);
            Some(out)
        }
        Shell::Bash | Shell::Zsh | Shell::Fish => profile_args
            .iter()
            .all(|a| ["-l", "--login", "-i", "--interactive", "-il", "-li"].contains(&a.as_str()))
            .then_some(launch_args),
    }
}

/// Arguments and Windows start directory for a WSL profile: a directory inside Linux
/// (`/home/…`, e.g. that of the tab it was opened from) goes to `--cd`, a Windows one becomes
/// the start directory (WSL opens it under `/mnt`), and without one it starts at `~`.
#[must_use]
pub fn wsl_start(args: &[String], dir: Option<&str>) -> (Vec<String>, Option<String>) {
    let mut out = args.to_vec();
    if args.iter().any(|a| a == "--cd" || a == "~" || a == "--") {
        return (out, dir.map(str::to_owned));
    }
    match dir.map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) if d.starts_with('/') => {
            out.extend(["--cd".to_owned(), d.to_owned()]);
            (out, None)
        }
        Some(d) => (out, Some(d.to_owned())),
        None => {
            out.extend(["--cd", "~"].map(str::to_owned));
            (out, None)
        }
    }
}

// ----- detection --------------------------------------------------------------------------

/// What detection reads from the system (injectable for tests).
pub trait DetectEnv {
    fn var(&self, name: &str) -> Option<String>;
    /// Whether `path` names an existing file.
    fn exists(&self, path: &str) -> bool;
    /// Names of the directories in `path`.
    fn subdirs(&self, path: &str) -> Vec<String>;
    fn read(&self, path: &str) -> Option<String>;
}

/// The real system.
#[derive(Debug, Clone, Copy)]
pub struct SystemEnv;

impl DetectEnv for SystemEnv {
    fn var(&self, name: &str) -> Option<String> {
        std::env::var(name).ok().filter(|v| !v.is_empty())
    }

    fn exists(&self, path: &str) -> bool {
        // App execution aliases (e.g. pwsh from the Store) are reparse points that do not
        // resolve to a regular file.
        std::fs::metadata(path)
            .map_or_else(|_| std::fs::symlink_metadata(path).is_ok(), |m| m.is_file())
    }

    fn subdirs(&self, path: &str) -> Vec<String> {
        std::fs::read_dir(path)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                    .filter_map(|e| e.file_name().into_string().ok())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn read(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }
}

/// How long `wsl.exe -l -q` may take (it can hang when WSL is half installed).
const WSL_TIMEOUT: Duration = Duration::from_secs(3);

/// Detects the shells of this computer. Blocking (runs `wsl.exe` on Windows): call it off
/// the main thread.
#[must_use]
pub fn detect_system() -> Vec<TerminalProfile> {
    let env = SystemEnv;
    if cfg!(windows) {
        let wsl = win_join(&system32(&env), "wsl.exe");
        let list = env
            .exists(&wsl)
            .then(|| run_with_timeout(&wsl, &["-l", "-q"], WSL_TIMEOUT))
            .flatten();
        detect_windows(&env, list.as_deref())
    } else {
        detect_unix(&env)
    }
}

/// Runs `program` and returns its standard output if it exits successfully within
/// `timeout`; otherwise kills it.
fn run_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let left = deadline.saturating_duration_since(Instant::now());
                let out = rx.recv_timeout(left.max(Duration::from_millis(100))).ok()?;
                return status.success().then_some(out);
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn win_join(dir: &str, rest: &str) -> String {
    format!("{}\\{rest}", dir.trim_end_matches(['\\', '/']))
}

fn system32(env: &dyn DetectEnv) -> String {
    let root = env
        .var("SystemRoot")
        .unwrap_or_else(|| r"C:\Windows".to_owned());
    win_join(&root, "System32")
}

/// Directories on `PATH` (`;`-separated on Windows, `:` elsewhere).
fn path_dirs(env: &dyn DetectEnv, separator: char) -> Vec<String> {
    env.var("PATH")
        .unwrap_or_default()
        .split(separator)
        .map(|d| d.trim().trim_matches('"').to_owned())
        .filter(|d| !d.is_empty())
        .collect()
}

/// The first of `candidates` that exists.
fn first_existing(env: &dyn DetectEnv, candidates: Vec<String>) -> Option<String> {
    candidates.into_iter().find(|c| env.exists(c))
}

/// `Program Files` directories (64-bit first, without duplicates).
fn program_dirs(env: &dyn DetectEnv) -> Vec<String> {
    let mut dirs: Vec<String> = Vec::new();
    for var in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(d) = env.var(var)
            && !dirs.iter().any(|x| x.eq_ignore_ascii_case(&d))
        {
            dirs.push(d);
        }
    }
    dirs
}

fn find_pwsh(env: &dyn DetectEnv) -> Option<String> {
    let mut candidates: Vec<String> = path_dirs(env, ';')
        .iter()
        .map(|d| win_join(d, "pwsh.exe"))
        .collect();
    for base in program_dirs(env) {
        candidates.push(win_join(&base, r"PowerShell\7\pwsh.exe"));
        candidates.push(win_join(&base, r"PowerShell\7-preview\pwsh.exe"));
    }
    if let Some(home) = env.var("USERPROFILE") {
        candidates.push(win_join(&home, r".dotnet\tools\pwsh.exe"));
    }
    first_existing(env, candidates)
}

/// Git for Windows' `bin\bash.exe` (it sets up the MSYS environment, unlike `usr\bin\bash.exe`).
fn find_git_bash(env: &dyn DetectEnv) -> Option<String> {
    let mut candidates: Vec<String> = program_dirs(env)
        .iter()
        .map(|b| win_join(b, r"Git\bin\bash.exe"))
        .collect();
    if let Some(local) = env.var("LOCALAPPDATA") {
        candidates.push(win_join(&local, r"Programs\Git\bin\bash.exe"));
    }
    // From `git.exe` on PATH: `<root>\cmd`, `<root>\bin` or `<root>\mingw64\bin`.
    for dir in path_dirs(env, ';') {
        if !env.exists(&win_join(&dir, "git.exe")) {
            continue;
        }
        let lower = dir.trim_end_matches(['\\', '/']).to_ascii_lowercase();
        let cut = [r"\mingw64\bin", r"\cmd", r"\bin"]
            .iter()
            .find_map(|suffix| lower.strip_suffix(suffix).map(str::len));
        if let Some(len) = cut {
            candidates.push(win_join(&dir[..len], r"bin\bash.exe"));
        }
    }
    first_existing(env, candidates)
}

/// `wsl.exe -l -q` output (UTF-16 on most Windows versions, UTF-8 with `WSL_UTF8`) → the
/// distribution names, without Docker Desktop's internal ones.
#[must_use]
pub fn parse_wsl_list(bytes: &[u8]) -> Vec<String> {
    let utf16 = bytes.len() >= 2
        && bytes.len().is_multiple_of(2)
        && bytes.iter().skip(1).step_by(2).any(|&b| b == 0);
    let text = if utf16 {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    let mut out: Vec<String> = Vec::new();
    for line in text.trim_start_matches('\u{feff}').lines() {
        let name = line.trim_matches(|c: char| c.is_whitespace() || c == '\0' || c == '\u{feff}');
        if name.is_empty() || name.starts_with("docker-desktop") || out.iter().any(|n| n == name) {
            continue;
        }
        out.push(name.to_owned());
    }
    out
}

/// Developer Command Prompt and PowerShell for each Visual Studio installation (found by its
/// `VsDevCmd.bat`, no `vswhere` needed).
fn visual_studio(env: &dyn DetectEnv, powershell: Option<&str>, cmd: &str) -> Vec<TerminalProfile> {
    let mut installs: Vec<(String, String, String)> = Vec::new();
    for base in program_dirs(env) {
        let root = win_join(&base, "Microsoft Visual Studio");
        let mut versions = env.subdirs(&root);
        versions.sort();
        for version in versions {
            let mut editions = env.subdirs(&win_join(&root, &version));
            editions.sort();
            for edition in editions {
                let dir = win_join(&root, &format!("{version}\\{edition}"));
                if env.exists(&win_join(&dir, r"Common7\Tools\VsDevCmd.bat")) {
                    installs.push((version.clone(), edition, dir));
                }
            }
        }
    }
    let several = installs.len() > 1;
    let mut out = Vec::new();
    for (version, edition, dir) in installs {
        // Visual Studio 2026 installs into `18`; earlier versions into their year.
        let year = match version.as_str() {
            "18" => "2026",
            v => v,
        };
        let suffix = if several {
            format!(" {year} ({edition})")
        } else {
            format!(" {year}")
        };
        let id = format!("vs-{version}-{}", edition.to_ascii_lowercase());
        let bat = win_join(&dir, r"Common7\Tools\VsDevCmd.bat");
        // `call` keeps cmd from removing the quotes around a path with parentheses.
        out.push(TerminalProfile::new(
            &format!("{id}-cmd"),
            &format!("Developer Command Prompt for VS{suffix}"),
            ProfileKind::DevCmd,
            cmd,
            &["/k", "call", &bat],
        ));
        let dll = win_join(&dir, r"Common7\Tools\Microsoft.VisualStudio.DevShell.dll");
        if let Some(ps) = powershell
            && env.exists(&dll)
        {
            let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
            let command = format!(
                "& {{ Import-Module {}; Enter-VsDevShell -VsInstallPath {} -SkipAutomaticLocation }}",
                quote(&dll),
                quote(&dir)
            );
            out.push(TerminalProfile::new(
                &format!("{id}-powershell"),
                &format!("Developer PowerShell for VS{suffix}"),
                ProfileKind::DevPowerShell,
                ps,
                &["-NoLogo", "-NoExit", "-Command", &command],
            ));
        }
    }
    out
}

/// Windows: Windows PowerShell, PowerShell 7, Command Prompt, Git Bash, the WSL
/// distributions in `wsl_list` (output of `wsl.exe -l -q`) and Visual Studio's developer
/// shells.
#[must_use]
pub fn detect_windows(env: &dyn DetectEnv, wsl_list: Option<&[u8]>) -> Vec<TerminalProfile> {
    use ProfileKind as K;
    let sys32 = system32(env);
    let mut out = Vec::new();
    let powershell = win_join(&sys32, r"WindowsPowerShell\v1.0\powershell.exe");
    let has_powershell = env.exists(&powershell);
    if has_powershell {
        out.push(TerminalProfile::new(
            "windows-powershell",
            "Windows PowerShell",
            K::WindowsPowerShell,
            &powershell,
            &["-NoLogo"],
        ));
    }
    if let Some(pwsh) = find_pwsh(env) {
        out.push(TerminalProfile::new(
            "pwsh",
            "PowerShell",
            K::PowerShell,
            &pwsh,
            &["-NoLogo"],
        ));
    }
    let cmd = env
        .var("ComSpec")
        .filter(|c| env.exists(c))
        .unwrap_or_else(|| win_join(&sys32, "cmd.exe"));
    if env.exists(&cmd) {
        out.push(TerminalProfile::new(
            "cmd",
            "Command Prompt",
            K::Cmd,
            &cmd,
            &[],
        ));
    }
    if let Some(bash) = find_git_bash(env) {
        let mut p = TerminalProfile::new(
            "git-bash",
            "Git Bash",
            K::GitBash,
            &bash,
            &["--login", "-i"],
        );
        // Keeps Git's /etc/profile from changing to the home directory.
        p.env.push(EnvVar {
            name: "CHERE_INVOKING".to_owned(),
            value: "1".to_owned(),
        });
        out.push(p);
    }
    let wsl = win_join(&sys32, "wsl.exe");
    for distro in wsl_list.map(parse_wsl_list).unwrap_or_default() {
        out.push(TerminalProfile::new(
            &format!("wsl-{distro}"),
            &distro,
            K::Wsl,
            &wsl,
            &["-d", &distro],
        ));
    }
    out.extend(visual_studio(
        env,
        has_powershell.then_some(powershell.as_str()),
        &cmd,
    ));
    show_only(&mut out, |p| p.id == "windows-powershell" || p.id == "cmd");
    out
}

/// Keeps the profiles `keep` picks in the new-tab menus and hides the rest (they stay listed
/// in Settings, one click from being shown). With none picked, the first one stays visible so
/// a new tab always has a shell.
fn show_only(profiles: &mut [TerminalProfile], keep: impl Fn(&TerminalProfile) -> bool) {
    for p in profiles.iter_mut() {
        p.hidden = !keep(p);
    }
    if profiles.iter().all(|p| p.hidden)
        && let Some(first) = profiles.first_mut()
    {
        first.hidden = false;
    }
}

/// macOS and Linux: the login shell (`$SHELL`), then the other shells in `/etc/shells` that
/// exist, one per name.
#[must_use]
pub fn detect_unix(env: &dyn DetectEnv) -> Vec<TerminalProfile> {
    let mut paths: Vec<String> = env.var("SHELL").into_iter().collect();
    if let Some(list) = env.read("/etc/shells") {
        paths.extend(
            list.lines()
                .map(str::trim)
                .filter(|l| l.starts_with('/'))
                .map(str::to_owned),
        );
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for path in paths {
        let base = base_name(&path);
        if base.is_empty() || NOT_SHELLS.contains(&base.as_str()) || !env.exists(&path) {
            continue;
        }
        if !seen.insert(base.clone()) {
            continue;
        }
        let (name, kind) = match base.as_str() {
            "bash" => ("Bash".to_owned(), ProfileKind::Bash),
            "zsh" => ("Zsh".to_owned(), ProfileKind::Zsh),
            "fish" => ("Fish".to_owned(), ProfileKind::Fish),
            "pwsh" => ("PowerShell".to_owned(), ProfileKind::PowerShell),
            "sh" | "dash" | "ksh" | "mksh" | "yash" | "ash" => (base.clone(), ProfileKind::Sh),
            _ => (base.clone(), ProfileKind::Custom),
        };
        let args: &[&str] = if LOGIN_SHELLS.contains(&base.as_str()) {
            &["-l"]
        } else {
            &[]
        };
        out.push(TerminalProfile::new(
            &format!("shell-{base}"),
            &name,
            kind,
            &path,
            args,
        ));
    }
    if out.is_empty() && env.exists("/bin/sh") {
        out.push(TerminalProfile::new(
            "shell-sh",
            "sh",
            ProfileKind::Sh,
            "/bin/sh",
            &["-l"],
        ));
    }
    // Only the login shell (found first) is offered in the new-tab menus.
    show_only(&mut out, |_| false);
    out
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct FakeEnv {
        vars: HashMap<String, String>,
        files: HashSet<String>,
        dirs: HashMap<String, Vec<String>>,
        contents: HashMap<String, String>,
    }

    impl FakeEnv {
        fn var(mut self, k: &str, v: &str) -> Self {
            self.vars.insert(k.to_owned(), v.to_owned());
            self
        }
        fn file(mut self, path: &str) -> Self {
            self.files.insert(path.to_ascii_lowercase());
            self
        }
        fn dir(mut self, path: &str, names: &[&str]) -> Self {
            self.dirs.insert(
                path.to_ascii_lowercase(),
                names.iter().map(|n| (*n).to_owned()).collect(),
            );
            self
        }
        fn content(mut self, path: &str, body: &str) -> Self {
            self.contents.insert(path.to_owned(), body.to_owned());
            self
        }
    }

    impl DetectEnv for FakeEnv {
        fn var(&self, name: &str) -> Option<String> {
            self.vars.get(name).cloned()
        }
        fn exists(&self, path: &str) -> bool {
            self.files.contains(&path.to_ascii_lowercase())
        }
        fn subdirs(&self, path: &str) -> Vec<String> {
            self.dirs
                .get(&path.to_ascii_lowercase())
                .cloned()
                .unwrap_or_default()
        }
        fn read(&self, path: &str) -> Option<String> {
            self.contents.get(path).cloned()
        }
    }

    fn windows_base() -> FakeEnv {
        FakeEnv::default()
            .var("SystemRoot", r"C:\WINDOWS")
            .var("ProgramFiles", r"C:\Program Files")
            .var("ProgramW6432", r"C:\Program Files")
            .var("ProgramFiles(x86)", r"C:\Program Files (x86)")
            .var("ComSpec", r"C:\WINDOWS\system32\cmd.exe")
            .var("USERPROFILE", r"C:\Users\me")
            .file(r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe")
            .file(r"C:\WINDOWS\system32\cmd.exe")
            .file(r"C:\WINDOWS\System32\wsl.exe")
    }

    fn utf16(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(u16::to_le_bytes).collect()
    }

    fn ids(p: &[TerminalProfile]) -> Vec<&str> {
        p.iter().map(|p| p.id.as_str()).collect()
    }

    #[test]
    fn bare_windows_has_powershell_and_cmd() {
        let p = detect_windows(&windows_base(), None);
        assert_eq!(ids(&p), ["windows-powershell", "cmd"]);
        assert_eq!(p[0].args, ["-NoLogo"]);
        assert_eq!(p[0].shell(), Some(Shell::PowerShell));
        assert_eq!(p[1].program, r"C:\WINDOWS\system32\cmd.exe");
        assert!(p.iter().all(|p| p.detected && !p.hidden));
        // No WSL distribution: `wsl.exe -l -q` fails, there is no output to parse.
        assert_eq!(detect_windows(&windows_base(), Some(&[])).len(), 2);
    }

    #[test]
    fn pwsh_git_bash_and_wsl() {
        let env = windows_base()
            .var(
                "PATH",
                r#"C:\WINDOWS\system32;"C:\Program Files\Git\cmd";C:\tools"#,
            )
            .file(r"C:\Program Files\PowerShell\7\pwsh.exe")
            .file(r"C:\Program Files\Git\cmd\git.exe")
            .file(r"C:\Program Files\Git\bin\bash.exe");
        let list = utf16("\u{feff}Ubuntu-22.04\r\ndocker-desktop\r\nDebian\r\n\r\n");
        let p = detect_windows(&env, Some(&list));
        assert_eq!(
            ids(&p),
            [
                "windows-powershell",
                "pwsh",
                "cmd",
                "git-bash",
                "wsl-Ubuntu-22.04",
                "wsl-Debian"
            ]
        );
        assert_eq!(p[1].program, r"C:\Program Files\PowerShell\7\pwsh.exe");
        let bash = &p[3];
        assert_eq!(bash.program, r"C:\Program Files\Git\bin\bash.exe");
        assert_eq!(bash.args, ["--login", "-i"]);
        assert_eq!(bash.shell(), Some(Shell::Bash));
        assert_eq!(bash.env[0].name, "CHERE_INVOKING");
        let wsl = &p[4];
        assert_eq!(wsl.program, r"C:\WINDOWS\System32\wsl.exe");
        assert_eq!(wsl.args, ["-d", "Ubuntu-22.04"]);
        assert!(wsl.is_wsl());
        assert_eq!(wsl.shell(), None);
        assert_eq!(wsl.shell_name(), None);
        assert_eq!(wsl.os_name().as_deref(), Some("Linux (WSL Ubuntu-22.04)"));
        // Only Windows PowerShell and Command Prompt are in the new-tab menus at first.
        let shown: Vec<&str> = p
            .iter()
            .filter(|p| !p.hidden)
            .map(|p| p.id.as_str())
            .collect();
        assert_eq!(shown, ["windows-powershell", "cmd"]);
    }

    #[test]
    fn something_stays_visible() {
        // Neither Windows PowerShell nor cmd: the first shell found is shown.
        let env = FakeEnv::default()
            .var("SystemRoot", r"C:\WINDOWS")
            .var("ProgramFiles", r"C:\Program Files")
            .file(r"C:\Program Files\PowerShell\7\pwsh.exe");
        let p = detect_windows(&env, None);
        assert_eq!(ids(&p), ["pwsh"]);
        assert!(!p[0].hidden);
    }

    #[test]
    fn pwsh_on_path_and_git_from_path() {
        let env = windows_base()
            .var("PATH", r"D:\apps\pwsh;D:\PortableGit\mingw64\bin")
            .file(r"D:\apps\pwsh\pwsh.exe")
            .file(r"D:\PortableGit\mingw64\bin\git.exe")
            .file(r"D:\PortableGit\bin\bash.exe");
        let p = detect_windows(&env, None);
        let find = |id: &str| p.iter().find(|p| p.id == id).unwrap().program.clone();
        assert_eq!(find("pwsh"), r"D:\apps\pwsh\pwsh.exe");
        assert_eq!(find("git-bash"), r"D:\PortableGit\bin\bash.exe");
    }

    #[test]
    fn visual_studio_developer_shells() {
        let vs = r"C:\Program Files (x86)\Microsoft Visual Studio";
        let env = windows_base()
            .dir(vs, &["2022", "Installer"])
            .dir(&format!(r"{vs}\2022"), &["BuildTools"])
            .file(&format!(r"{vs}\2022\BuildTools\Common7\Tools\VsDevCmd.bat"))
            .file(&format!(
                r"{vs}\2022\BuildTools\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
            ));
        let p = detect_windows(&env, None);
        let cmd = p.iter().find(|p| p.kind == ProfileKind::DevCmd).unwrap();
        assert_eq!(cmd.name, "Developer Command Prompt for VS 2022");
        assert_eq!(cmd.args[..2], ["/k", "call"]);
        assert!(cmd.args[2].ends_with(r"\VsDevCmd.bat"));
        assert_eq!(cmd.shell(), Some(Shell::Cmd));
        let ps = p
            .iter()
            .find(|p| p.kind == ProfileKind::DevPowerShell)
            .unwrap();
        assert_eq!(ps.id, "vs-2022-buildtools-powershell");
        assert!(ps.args[3].contains("Enter-VsDevShell -VsInstallPath 'C:\\Program Files (x86)"));
        // An incomplete installation without VsDevCmd.bat is skipped.
        let env = windows_base()
            .dir(vs, &["18"])
            .dir(&format!(r"{vs}\18"), &["BuildTools"]);
        assert!(
            detect_windows(&env, None)
                .iter()
                .all(|p| p.kind != ProfileKind::DevCmd)
        );
    }

    #[test]
    fn wsl_list_parsing() {
        assert_eq!(
            parse_wsl_list(&utf16("Ubuntu\r\nkali-linux\r\n")),
            ["Ubuntu", "kali-linux"]
        );
        assert_eq!(parse_wsl_list(b"Ubuntu\nUbuntu\n"), ["Ubuntu"]);
        assert!(parse_wsl_list(&[]).is_empty());
        assert!(parse_wsl_list(&utf16("docker-desktop-data\r\n")).is_empty());
    }

    #[test]
    fn unix_login_shell_first() {
        let env = FakeEnv::default()
            .var("SHELL", "/usr/bin/zsh")
            .content(
                "/etc/shells",
                "# /etc/shells\n/bin/sh\n/bin/bash\n/usr/bin/bash\n/bin/zsh\n/usr/bin/zsh\n\
                 /usr/bin/fish\n/usr/sbin/nologin\n/usr/bin/tmux\n/bin/ksh\n",
            )
            .file("/bin/sh")
            .file("/bin/bash")
            .file("/usr/bin/bash")
            .file("/bin/zsh")
            .file("/usr/bin/zsh")
            .file("/usr/sbin/nologin")
            .file("/usr/bin/tmux");
        let p = detect_unix(&env);
        assert_eq!(ids(&p), ["shell-zsh", "shell-sh", "shell-bash"]);
        assert_eq!(p[0].program, "/usr/bin/zsh");
        assert_eq!(p[0].name, "Zsh");
        assert!(p.iter().all(|p| p.args == ["-l"]));
        // Only the login shell is in the new-tab menus at first.
        assert_eq!(
            p.iter().map(|p| p.hidden).collect::<Vec<_>>(),
            [false, true, true]
        );
        // Nothing found: /bin/sh.
        let p = detect_unix(&FakeEnv::default().file("/bin/sh"));
        assert_eq!(ids(&p), ["shell-sh"]);
        assert!(detect_unix(&FakeEnv::default()).is_empty());
    }

    fn profile(id: &str, hidden: bool) -> TerminalProfile {
        let mut p = TerminalProfile::new(id, id, ProfileKind::Custom, "/bin/sh", &[]);
        p.hidden = hidden;
        p
    }

    #[test]
    fn resolving_profiles() {
        let prefs = ProfilesPrefs {
            profiles: vec![profile("a", true), profile("b", false), profile("c", false)],
            default_profile: Some("c".into()),
        };
        assert_eq!(prefs.resolve(Some("a")).unwrap().id, "a");
        assert_eq!(prefs.resolve(Some("gone")).unwrap().id, "c");
        assert_eq!(prefs.resolve(None).unwrap().id, "c");
        let prefs = ProfilesPrefs {
            default_profile: Some("a".into()),
            ..prefs
        };
        assert_eq!(prefs.resolve(None).unwrap().id, "b");
        assert_eq!(ProfilesPrefs::default().resolve(Some("a")), None);
    }

    #[test]
    fn documents_parse_leniently() {
        let prefs: ProfilesPrefs = crate::prefs::parse(Some(serde_json::json!({
            "profiles": [
                { "id": "x", "name": "X", "program": "/bin/zsh", "kind": "zsh" },
                { "id": "broken" },
                { "id": "y", "name": "Y", "program": "nu", "kind": "nushell", "hidden": true,
                  "env": [{ "name": "A", "value": "1" }] },
            ],
            "defaultProfile": "y",
            "newTab": "last",
        })));
        assert_eq!(prefs.profiles.len(), 2);
        assert_eq!(prefs.profiles[0].kind, ProfileKind::Zsh);
        assert_eq!(prefs.profiles[1].kind, ProfileKind::Custom);
        assert!(prefs.profiles[1].hidden);
        assert_eq!(prefs.default_profile.as_deref(), Some("y"));
        let prefs: ProfilesPrefs =
            crate::prefs::parse(Some(serde_json::json!({ "profiles": "nope" })));
        assert!(prefs.profiles.is_empty());
    }

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn integration_with_profile_arguments() {
        let ps_launch = strings(&["-NoLogo", "-NoExit", "-Command", ". load"]);
        assert_eq!(
            integrated_args(Shell::PowerShell, &strings(&["-NoLogo"]), ps_launch.clone()),
            Some(ps_launch.clone())
        );
        assert_eq!(
            integrated_args(
                Shell::PowerShell,
                &strings(&[
                    "-NoProfile",
                    "-NoExit",
                    "-Command",
                    "& { Enter-VsDevShell }"
                ]),
                ps_launch.clone()
            ),
            Some(strings(&[
                "-NoProfile",
                "-NoLogo",
                "-NoExit",
                "-Command",
                "& { Enter-VsDevShell }; . load"
            ]))
        );
        assert_eq!(
            integrated_args(Shell::PowerShell, &strings(&["-File", "x.ps1"]), ps_launch),
            None
        );
        let bash_launch = strings(&["--rcfile", "rc", "-i"]);
        assert_eq!(
            integrated_args(
                Shell::Bash,
                &strings(&["--login", "-i"]),
                bash_launch.clone()
            ),
            Some(bash_launch.clone())
        );
        assert_eq!(
            integrated_args(Shell::Bash, &strings(&["-c", "htop"]), bash_launch),
            None
        );
        assert_eq!(
            integrated_args(Shell::Cmd, &strings(&["/k", "call", "x.bat"]), Vec::new()),
            Some(strings(&["/k", "call", "x.bat"]))
        );
    }

    #[test]
    fn wsl_start_directory() {
        let args = strings(&["-d", "Ubuntu"]);
        assert_eq!(
            wsl_start(&args, None),
            (strings(&["-d", "Ubuntu", "--cd", "~"]), None)
        );
        assert_eq!(
            wsl_start(&args, Some("/home/me/src")),
            (strings(&["-d", "Ubuntu", "--cd", "/home/me/src"]), None)
        );
        assert_eq!(
            wsl_start(&args, Some(r"C:\src")),
            (args.clone(), Some(r"C:\src".to_owned()))
        );
        let own = strings(&["-d", "Ubuntu", "--cd", "/srv"]);
        assert_eq!(
            wsl_start(&own, Some("/home")),
            (own.clone(), Some("/home".to_owned()))
        );
    }
}
