// SPDX-License-Identifier: GPL-3.0-or-later
//! The environment of the user's login shell, for programs Termwire finds and starts on its own
//! (language servers) rather than in a terminal.
//!
//! An app started from the Dock, Finder, a desktop file or a launcher does not get the
//! environment of the user's shell: on macOS its `PATH` is `/usr/bin:/bin:/usr/sbin:/sbin`,
//! without Homebrew, `~/.local/bin`, SDKMAN, asdf or mise, and without `JAVA_HOME` and the like
//! that a shell's start-up files set. Programs installed the usual way are then "not found",
//! or start and fail to find their runtime (a Kotlin server without `java`).
//!
//! As editors do, Termwire asks the user's shell once, as a terminal would start it (a login,
//! interactive shell), what its environment is: it runs `env -0` between two markers, with
//! `TERMWIRE_RESOLVING_ENVIRONMENT=1` set (start-up files can skip slow parts with it), no
//! input and a time limit. The answer is renewed in the background when it is more than a
//! minute old, so a `PATH` changed meanwhile is picked up soon after. Not on Windows, where
//! apps get the user's environment, nor on phones.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// How long the shell may take to start and answer.
const TIMEOUT: Duration = Duration::from_secs(5);
/// How long an answer is used before the shell is asked again.
const FRESH: Duration = Duration::from_mins(1);

/// Variables of the shell process itself, not of the user's environment.
const SKIP: &[&str] = &[
    "_",
    "PWD",
    "OLDPWD",
    "SHLVL",
    "PS1",
    "PS2",
    "TERMWIRE_RESOLVING_ENVIRONMENT",
];

/// Directories with programs besides `PATH`: where package managers and installers put them,
/// for when the shell could not be asked (and for programs a shell's `PATH` leaves out).
const EXTRA_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/opt/local/bin",
    "/snap/bin",
    "/run/current-system/sw/bin",
    "/usr/bin",
    "/bin",
    "~/.local/bin",
    "~/bin",
    "~/.cargo/bin",
    "~/go/bin",
    "~/.bun/bin",
    "~/.deno/bin",
    "~/.nix-profile/bin",
    "~/.volta/bin",
    "~/.dotnet/tools",
    "~/.asdf/shims",
    "~/.local/share/mise/shims",
    "~/.pyenv/shims",
    "~/.rbenv/shims",
    "~/.sdkman/candidates/java/current/bin",
    "~/.sdkman/candidates/kotlin/current/bin",
    // Container tools: Docker Desktop (installed for this user only), OrbStack, Rancher
    // Desktop and Podman's macOS installer.
    "~/.docker/bin",
    "/Applications/Docker.app/Contents/Resources/bin",
    "~/.orbstack/bin",
    "~/.rd/bin",
    "/opt/podman/bin",
];

type Env = Arc<HashMap<String, String>>;

/// The login shell's environment (`None`: the shell could not be asked).
static ENV: Renewed<Option<Env>> = Renewed::new(FRESH);

/// The environment of the user's login shell (`None` where it is not asked, or did not
/// answer). Only before the first answer does this wait for the shell (at most [`TIMEOUT`]):
/// call it off the async runtime. [`prewarm`] asks at start-up.
pub fn login_env() -> Option<Env> {
    if cfg!(any(windows, mobile)) {
        return None;
    }
    ENV.get(|| {
        let env = shell().and_then(|s| ask(&s)).map(Arc::new);
        if env.is_none() {
            tracing::warn!("could not read the login shell's environment");
        }
        env
    })
}

/// Reads the login shell's environment ahead of the first program that needs it (blocks: run
/// it on a thread of its own).
pub fn prewarm() {
    let _ = login_env();
}

/// A value that takes a while to get, kept and renewed: one older than `fresh` is still
/// returned while a new one is got on a thread of its own (once at a time); only the first
/// caller waits, and callers at the same time wait for the same answer.
struct Renewed<T> {
    value: Mutex<Option<(Instant, T)>>,
    /// Held while the value is got.
    getting: Mutex<()>,
    renewing: AtomicBool,
    fresh: Duration,
}

impl<T: Clone + Send + 'static> Renewed<T> {
    const fn new(fresh: Duration) -> Self {
        Self {
            value: Mutex::new(None),
            getting: Mutex::new(()),
            renewing: AtomicBool::new(false),
            fresh,
        }
    }

    fn get(&'static self, get: fn() -> T) -> T {
        let kept = self.value.lock().clone();
        if let Some((at, value)) = kept {
            if at.elapsed() >= self.fresh {
                self.renew(get);
            }
            return value;
        }
        let _getting = self.getting.lock();
        // Got while this waited.
        if let Some((_, value)) = self.value.lock().clone() {
            return value;
        }
        self.keep(get())
    }

    fn keep(&self, value: T) -> T {
        *self.value.lock() = Some((Instant::now(), value.clone()));
        value
    }

    fn renew(&'static self, get: fn() -> T) {
        if self
            .renewing
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        let spawned = std::thread::Builder::new()
            .name("renew".into())
            .spawn(move || {
                {
                    let _getting = self.getting.lock();
                    self.keep(get());
                }
                self.renewing.store(false, Ordering::Release);
            });
        if spawned.is_err() {
            self.renewing.store(false, Ordering::Release);
        }
    }
}

/// The variables a program started for the user gets on top of Termwire's own: the login
/// shell's.
pub fn vars() -> Vec<(String, String)> {
    login_env().map_or_else(Vec::new, |env| {
        env.iter()
            .filter(|(k, _)| !SKIP.contains(&k.as_str()))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    })
}

/// Where programs are looked for, in order: the login shell's `PATH`, Termwire's own `PATH`,
/// then the usual install directories (except on Windows, where `PATH` is complete).
pub fn search_path() -> Vec<PathBuf> {
    let shell_path = login_env().and_then(|env| env.get("PATH").cloned());
    let own = std::env::var_os("PATH");
    search_dirs(
        shell_path.as_deref().map(std::ffi::OsStr::new),
        own.as_deref(),
        dirs::home_dir().as_deref(),
    )
}

fn search_dirs(
    shell_path: Option<&std::ffi::OsStr>,
    own: Option<&std::ffi::OsStr>,
    home: Option<&Path>,
) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for path in [shell_path, own].into_iter().flatten() {
        dirs.extend(std::env::split_paths(path));
    }
    if !cfg!(windows) {
        dirs.extend(
            EXTRA_DIRS
                .iter()
                .filter_map(|d| match d.strip_prefix("~/") {
                    Some(rest) => home.map(|h| h.join(rest)),
                    None => Some(PathBuf::from(d)),
                }),
        );
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| d.is_absolute() && seen.insert(d.clone()));
    dirs
}

/// The user's login shell.
fn shell() -> Option<PathBuf> {
    let shell = std::env::var_os("SHELL")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .unwrap_or_else(|| PathBuf::from("/bin/sh"));
    shell.is_file().then_some(shell)
}

/// The arguments that make `shell` start as in a terminal and run `script`.
fn shell_args(shell: &Path, script: &str) -> Vec<String> {
    let name = shell.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut args: Vec<String> = match name {
        // csh only takes `-l` on its own.
        "csh" | "tcsh" => vec!["-i".into()],
        // POSIX sh and dash read ~/.profile as login shells; `-i` would only add noise.
        "sh" | "dash" => vec!["-l".into()],
        _ => vec!["-l".into(), "-i".into()],
    };
    args.push("-c".into());
    args.push(script.into());
    args
}

/// Runs `shell` and reads the environment it prints.
fn ask(shell: &Path) -> Option<HashMap<String, String>> {
    let marker = format!("__termwire_env_{}__", uuid::Uuid::now_v7().simple());
    // `printf` and `env` are in every shell Termwire knows (fish and nushell's external
    // `env` included); the markers fence off what start-up files print.
    let script = format!("printf '%s' '{marker}'; env -0; printf '%s' '{marker}'");
    let mut cmd = std::process::Command::new(shell);
    cmd.args(shell_args(shell, &script))
        .env("TERMWIRE_RESOLVING_ENVIRONMENT", "1")
        .current_dir(dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    // A session of its own, without a controlling terminal: an interactive shell would take
    // the terminal Termwire was started from (`termwire --wait` as an editor) as its own, and
    // being killed, never give it back. Its processes are a group to kill together.
    #[cfg(unix)]
    own_session(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    // Read on a thread, so a large environment never fills the pipe while we wait.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stdout, &mut out);
        let _ = tx.send(out);
    });
    let out = rx.recv_timeout(TIMEOUT);
    // Done or not, the shell goes (an interactive shell can linger on a job), with what it
    // started: a program left holding its output would keep the reader waiting.
    #[cfg(unix)]
    let _ = rustix::process::kill_process_group(
        rustix::process::Pid::from_child(&child),
        rustix::process::Signal::KILL,
    );
    let _ = child.kill();
    let _ = child.wait();
    parse(&out.ok()?, &marker)
}

/// Starts `cmd` in a new session (`setsid`): without a controlling terminal, leading its own
/// process group.
#[cfg(unix)]
#[allow(unsafe_code)]
fn own_session(cmd: &mut std::process::Command) {
    use std::os::unix::process::CommandExt as _;
    // SAFETY: the closure runs between fork and exec, and only makes the `setsid` system
    // call, which is async-signal-safe; it allocates nothing and takes no locks.
    unsafe {
        cmd.pre_exec(|| rustix::process::setsid().map(drop).map_err(Into::into));
    }
}

/// The variables between the two markers of `out` (`env -0`: `NAME=value` items ended by NUL).
fn parse(out: &[u8], marker: &str) -> Option<HashMap<String, String>> {
    let text = String::from_utf8_lossy(out);
    let start = text.find(marker)? + marker.len();
    let end = start + text[start..].find(marker)?;
    let vars: HashMap<String, String> = text[start..end]
        .split('\0')
        .filter_map(|item| {
            let (k, v) = item.split_once('=')?;
            (!k.is_empty() && !k.contains(char::is_whitespace))
                .then(|| (k.to_owned(), v.to_owned()))
        })
        .collect();
    // An answer without a PATH is not an environment.
    vars.contains_key("PATH").then_some(vars)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_answers_are_used_while_a_new_one_is_got() {
        use std::sync::atomic::AtomicUsize;
        static ASKED: AtomicUsize = AtomicUsize::new(0);
        fn ask() -> usize {
            std::thread::sleep(Duration::from_millis(200));
            ASKED.fetch_add(1, Ordering::SeqCst) + 1
        }
        let renewed: &'static Renewed<usize> = Box::leak(Box::new(Renewed::new(Duration::ZERO)));
        // The first callers wait, for one answer.
        let first: Vec<usize> = std::thread::scope(|s| {
            let waiting: Vec<_> = (0..3).map(|_| s.spawn(|| renewed.get(ask))).collect();
            waiting
                .into_iter()
                .map(|h| h.join().expect("join"))
                .collect()
        });
        assert_eq!(first, [1, 1, 1]);
        // Then the old answer comes back at once while one new one is got.
        let start = Instant::now();
        assert_eq!(renewed.get(ask), 1);
        assert_eq!(renewed.get(ask), 1);
        assert!(start.elapsed() < Duration::from_millis(150));
        while renewed.renewing.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(ASKED.load(Ordering::SeqCst), 2);
        assert_eq!(renewed.value.lock().as_ref().map(|(_, v)| *v), Some(2));
    }

    #[test]
    fn reads_the_variables_between_the_markers() {
        let out = b"Last login: today\nwelcome!\x1b[0m MARKPATH=/opt/homebrew/bin:/usr/bin\0JAVA_HOME=/opt/jdk\0MULTI=a\nb=c\0MARKtrailing prompt";
        let env = parse(out, "MARK").expect("env");
        assert_eq!(env["PATH"], "/opt/homebrew/bin:/usr/bin");
        assert_eq!(env["JAVA_HOME"], "/opt/jdk");
        // Values may hold newlines and `=`.
        assert_eq!(env["MULTI"], "a\nb=c");
        // Text before the first marker (a banner) is not a variable.
        assert_eq!(env.len(), 3);
    }

    #[test]
    fn needs_both_markers_and_a_path() {
        assert!(parse(b"MARK PATH=/usr/bin\0", "MARK").is_none());
        assert!(parse(b"MARKHOME=/home/you\0MARK", "MARK").is_none());
        assert!(parse(b"no answer", "MARK").is_none());
    }

    #[test]
    fn starts_shells_as_a_terminal_would() {
        let args = |s: &str| shell_args(Path::new(s), "env");
        assert_eq!(args("/bin/zsh"), ["-l", "-i", "-c", "env"]);
        assert_eq!(args("/opt/homebrew/bin/fish"), ["-l", "-i", "-c", "env"]);
        assert_eq!(args("/bin/tcsh"), ["-i", "-c", "env"]);
        assert_eq!(args("/bin/sh"), ["-l", "-c", "env"]);
    }

    #[cfg(unix)]
    #[test]
    fn searches_the_shells_path_then_its_own_then_install_folders() {
        let dirs = search_dirs(
            Some("/opt/homebrew/bin:/home/you/.sdkman/candidates/java/current/bin".as_ref()),
            Some("/usr/bin:/bin:relative".as_ref()),
            Some(Path::new("/home/you")),
        );
        let s: Vec<String> = dirs.iter().map(|d| d.display().to_string()).collect();
        assert_eq!(
            s[..4],
            [
                "/opt/homebrew/bin",
                "/home/you/.sdkman/candidates/java/current/bin",
                "/usr/bin",
                "/bin"
            ]
        );
        // Each folder once, and never a relative one.
        assert_eq!(s.iter().filter(|d| *d == "/opt/homebrew/bin").count(), 1);
        assert!(!s.iter().any(|d| d == "relative"));
        assert!(s.contains(&"/home/you/.local/bin".to_owned()));
    }

    #[cfg(unix)]
    #[test]
    fn asks_a_shell_for_its_environment() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tmp");
        // A "shell" that prints a banner, then runs the script as sh would.
        let shell = dir.path().join("myshell");
        std::fs::write(
            &shell,
            "#!/bin/sh\necho 'Welcome!'\nshift 2\nPATH=/from/rc:$PATH FROM_RC=yes /bin/sh -c \"$2\"\n",
        )
        .expect("write");
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let env = ask(&shell).expect("env");
        assert!(env["PATH"].starts_with("/from/rc:"));
        assert_eq!(env["FROM_RC"], "yes");
        assert_eq!(env["TERMWIRE_RESOLVING_ENVIRONMENT"], "1");
    }

    #[cfg(unix)]
    #[test]
    fn what_the_shell_started_goes_with_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tmp");
        let pid_file = dir.path().join("pid");
        // A "shell" whose start-up leaves a program holding its output: no answer comes.
        let shell = dir.path().join("myshell");
        std::fs::write(
            &shell,
            format!(
                "#!/bin/sh\nsleep 1000 &\necho $! > '{}'\nwait\n",
                pid_file.display()
            ),
        )
        .expect("write");
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).expect("mode");
        assert!(ask(&shell).is_none());
        let pid: i32 = std::fs::read_to_string(&pid_file)
            .expect("pid")
            .trim()
            .parse()
            .expect("number");
        let pid = rustix::process::Pid::from_raw(pid).expect("pid");
        // Killed (and reaped by init, or a zombie of the shell for a moment).
        let gone = (0..100).any(|_| {
            let alive = rustix::process::test_kill_process(pid).is_ok()
                && !std::fs::read_to_string(format!("/proc/{}/stat", pid.as_raw_nonzero()))
                    .is_ok_and(|s| s.contains(") Z "));
            if alive {
                std::thread::sleep(Duration::from_millis(20));
            }
            !alive
        });
        assert!(gone, "the shell's program still runs");
    }
}
