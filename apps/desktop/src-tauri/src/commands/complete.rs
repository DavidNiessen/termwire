// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal autocomplete backed by the deterministic `term-intel` engine.
//!
//! The UI sends the input line at the prompt; this answers with suggestions plus how many
//! characters to delete before and after the cursor, so accepting one is a matter of typing
//! keys. Completers are cached per host and rebuilt when the vault changes.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Emitter, Manager, State};
use term_intel::{Completer, Completion, PathEntry, SuggestionKind};

use crate::commands::discover;
use crate::commands::files::FilesState;
use crate::commands::logs::history_doc;
use crate::error::CmdResult;
use crate::state::AppState;

/// How long a cached completer is trusted before it is rebuilt from the vault.
const MAX_AGE: Duration = Duration::from_mins(1);
/// How long a directory listing may take before suggestions go out without paths.
const LIST_TIMEOUT: Duration = Duration::from_millis(400);
/// Directory entries passed to the engine at most.
const MAX_ENTRIES: usize = 2000;
/// Commands remembered per host until the session that ran them stores them.
const MAX_RECENT: usize = 500;
/// Longest input line that is completed.
const MAX_LINE: usize = 4096;
/// How long the commands found on a machine are trusted.
const COMMANDS_MAX_AGE: Duration = Duration::from_mins(5);
/// How long to wait before searching a machine again after the search failed.
const COMMANDS_RETRY: Duration = Duration::from_secs(30);
/// How long generated values (branches, scripts, …) are reused.
const VALUES_MAX_AGE: Duration = Duration::from_secs(8);

type Values = Arc<Vec<term_intel::generators::Value>>;

/// A listing of the commands of a machine.
struct Found {
    commands: Vec<term_intel::KnownCommand>,
    /// As completers use them: built once per listing (it sorts thousands of names), not per
    /// keystroke.
    set: Arc<term_intel::KnownCommandSet>,
}

impl Found {
    fn new(commands: Vec<term_intel::KnownCommand>) -> Self {
        let set = Arc::new(term_intel::KnownCommandSet::new(commands.iter().cloned()));
        Self { commands, set }
    }
}

/// Commands found on one machine.
struct Discovered {
    at: Instant,
    /// The last successful listing.
    commands: Option<Arc<Found>>,
    /// A listing is running.
    pending: bool,
    /// A folder on `PATH` changed since: list again at the next request.
    stale: bool,
    /// Which listing this entry waits for (see [`next_run`]): one that ends after the entry
    /// was dropped (the session ended, the vault locked) or replaced is not kept.
    run: u64,
}

fn next_run() -> u64 {
    static RUNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    RUNS.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// The event terminals get when the commands of a machine changed (they reload the commands
/// they highlight as known).
pub const COMMANDS_CHANGED_EVENT: &str = "term://commands-changed";

struct Entry {
    completer: Completer,
    built: Instant,
}

/// Cached completers, keyed by host id (`""` for sessions without a saved host).
#[derive(Default)]
pub struct CompletionState {
    cache: Mutex<HashMap<String, Entry>>,
    /// Commands run in this app session that the vault history may not have yet.
    recent: Mutex<HashMap<String, Vec<(String, i64)>>>,
    /// SFTP channels on the SSH connection of a terminal session, by session id.
    session_fs: Mutex<HashMap<String, Arc<dyn sftp_engine::FileSystem>>>,
    /// The SSH connection of a terminal session, by session id (to run git there).
    session_conn: Mutex<HashMap<String, Arc<dyn container_engine::exec::Exec>>>,
    /// The last directory listing the shell of a terminal session reported (for sessions
    /// without SFTP), by session id.
    reported: Mutex<HashMap<String, term_intel::listing::Listing>>,
    /// Commands found per machine (see [`machine_key`]).
    discovered: Mutex<HashMap<String, Discovered>>,
    /// Recently generated argument values, by machine, directory and kind.
    values: Mutex<HashMap<String, (Instant, Values)>>,
}

/// Lists the commands of machine `key` in the background. Terminals hear when they changed;
/// on this device, the folders they were found in are watched, so that a script put there
/// (or made executable) is known at once.
fn discover_commands(
    key: String,
    run: u64,
    fs: Arc<dyn sftp_engine::FileSystem>,
    local: bool,
    app: AppHandle,
) {
    tauri::async_runtime::spawn(async move {
        let found = discover::commands(fs.clone(), local).await;
        let state = app.state::<CompletionState>();
        let (changed, dirs) = {
            let mut map = state.discovered.lock();
            // Forgotten (or listed again) meanwhile.
            if map.get(&key).is_none_or(|d| d.run != run) {
                return;
            }
            let before = map.get(&key).and_then(|d| d.commands.clone());
            // Keep the last good listing when this one failed.
            let (commands, dirs) = match found {
                Some(f) => (Some(Arc::new(Found::new(f.commands))), Some(f.dirs)),
                None => (before.clone(), None),
            };
            let changed = match (&before, &commands) {
                (Some(a), Some(b)) => !same_names(&a.commands, &b.commands),
                _ => false,
            };
            map.insert(
                key.clone(),
                Discovered {
                    at: Instant::now(),
                    commands,
                    pending: false,
                    stale: false,
                    run,
                },
            );
            (changed, dirs)
        };
        if changed {
            let _ = app.emit(COMMANDS_CHANGED_EVENT, ());
        }
        if local && let Some(dirs) = dirs {
            let hook_app = app.clone();
            let hook: crate::fs_watch::Hook = Arc::new(move |_| {
                let state = hook_app.state::<CompletionState>();
                // Nothing to refresh once forgotten (the vault locked).
                match state.discovered.lock().get_mut(&key) {
                    Some(d) => d.stale = true,
                    None => return,
                }
                // List them again now, rather than at the next completion.
                let _ = state.commands(&key, &fs, true, &hook_app);
            });
            let dirs = dirs.into_iter().map(std::path::PathBuf::from).collect();
            app.state::<crate::fs_watch::FsWatch>()
                .set(&app, "commands:local", dirs, Some(hook));
        }
    });
}

/// Whether two listings have the same commands.
fn same_names(a: &[term_intel::KnownCommand], b: &[term_intel::KnownCommand]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.name == y.name)
}

fn key(host_id: Option<core_model::HostId>) -> String {
    host_id.map(|h| h.0.to_string()).unwrap_or_default()
}

impl CompletionState {
    /// Drops every cached completer, e.g. after the vault changed.
    pub fn invalidate(&self) {
        self.cache.lock().clear();
    }

    /// Forgets everything, including recent commands (on vault lock).
    pub fn clear(&self) {
        self.cache.lock().clear();
        self.recent.lock().clear();
        self.session_fs.lock().clear();
        self.session_conn.lock().clear();
        self.discovered.lock().clear();
        self.values.lock().clear();
        self.reported.lock().clear();
    }

    /// Makes the files of a remote terminal session available to completion, the explorer
    /// beside it, git and search: an SFTP channel on the session's own connection (no second
    /// login), or a container's files; `exec` runs programs where those files are.
    pub fn attach(
        &self,
        session_id: &str,
        fs: Arc<dyn sftp_engine::FileSystem>,
        exec: Arc<dyn container_engine::exec::Exec>,
    ) {
        self.session_fs.lock().insert(session_id.to_owned(), fs);
        self.session_conn.lock().insert(session_id.to_owned(), exec);
    }

    /// The SFTP channel of a remote terminal session, if it has one.
    pub fn session_fs(&self, session_id: &str) -> Option<Arc<dyn sftp_engine::FileSystem>> {
        self.session_fs.lock().get(session_id).cloned()
    }

    /// Where programs run for a remote terminal session with a file channel.
    pub fn session_exec(&self, session_id: &str) -> Option<Arc<dyn container_engine::exec::Exec>> {
        self.session_conn
            .lock()
            .get(session_id)
            .filter(|c| !c.is_closed())
            .cloned()
    }

    /// Forgets a session that ended.
    /// Keeps the directory listing the shell of a session reported.
    pub fn report_listing(&self, session_id: &str, listing: term_intel::listing::Listing) {
        self.reported.lock().insert(session_id.to_owned(), listing);
    }

    pub fn detach(&self, session_id: &str) {
        self.reported.lock().remove(session_id);
        self.session_conn.lock().remove(session_id);
        if self.session_fs.lock().remove(session_id).is_some() {
            let key = format!("session:{session_id}");
            self.discovered.lock().remove(&key);
            self.values
                .lock()
                .retain(|k, _| !k.starts_with(&format!("{key}\0")));
        }
    }

    /// The commands found on the machine `key`, starting a listing in the background when
    /// there is none yet (the first requests then go without), when it is old or when a folder
    /// it was found in changed.
    fn commands(
        &self,
        key: &str,
        fs: &Arc<dyn sftp_engine::FileSystem>,
        local: bool,
        app: &AppHandle,
    ) -> Option<Arc<Found>> {
        let mut map = self.discovered.lock();
        if let Some(d) = map.get(key) {
            let fresh = match &d.commands {
                Some(_) => !d.stale && d.at.elapsed() < COMMANDS_MAX_AGE,
                None => d.at.elapsed() < COMMANDS_RETRY,
            };
            if d.pending || fresh {
                return d.commands.clone();
            }
        }
        let stale = map.get(key).and_then(|d| d.commands.clone());
        let run = next_run();
        map.insert(
            key.to_owned(),
            Discovered {
                at: Instant::now(),
                commands: stale.clone(),
                pending: true,
                stale: false,
                run,
            },
        );
        drop(map);
        discover_commands(key.to_owned(), run, fs.clone(), local, app.clone());
        stale
    }

    async fn values(
        &self,
        key: &str,
        fs: &dyn sftp_engine::FileSystem,
        cwd: Option<&str>,
        kind: term_intel::ArgKind,
        path: &[String],
    ) -> Arc<Vec<term_intel::generators::Value>> {
        let cache_key = format!(
            "{key}\0{}\0{kind:?}\0{}",
            cwd.unwrap_or_default(),
            path.first().map(String::as_str).unwrap_or_default()
        );
        if let Some((at, v)) = self.values.lock().get(&cache_key)
            && at.elapsed() < VALUES_MAX_AGE
        {
            return v.clone();
        }
        let found = tokio::time::timeout(
            discover::VALUES_TIMEOUT,
            discover::values(fs, cwd, kind, path),
        )
        .await
        .unwrap_or_default();
        let found = Arc::new(found);
        let mut map = self.values.lock();
        if map.len() > 256 {
            map.clear();
        }
        map.insert(cache_key, (Instant::now(), found.clone()));
        found
    }

    /// Records a command that just ran so it is suggested right away.
    pub fn record(&self, host_id: Option<core_model::HostId>, command: &str) {
        let command = command.trim();
        if command.is_empty() {
            return;
        }
        let k = key(host_id);
        let now = now_secs();
        if let Some(e) = self.cache.lock().get_mut(&k) {
            e.completer.history_mut().record(command, Some(now));
        }
        let mut recent = self.recent.lock();
        let list = recent.entry(k).or_default();
        if list.len() < MAX_RECENT {
            list.push((command.to_owned(), now));
        }
    }

    /// Commands run in this app session that the vault history may not have yet (with when).
    pub fn recent(&self, host_id: Option<core_model::HostId>) -> Vec<(String, i64)> {
        self.recent
            .lock()
            .get(&key(host_id))
            .cloned()
            .unwrap_or_default()
    }

    /// Forgets `command` (deleted from the history): no longer suggested.
    pub fn forget(&self, host_id: Option<core_model::HostId>, command: &str) {
        if let Some(list) = self.recent.lock().get_mut(&key(host_id)) {
            list.retain(|(c, _)| c != command);
        }
        self.invalidate();
    }

    /// Called once the session's commands are stored in the vault history.
    pub fn stored(&self, host_id: Option<core_model::HostId>) {
        self.recent.lock().remove(&key(host_id));
        self.invalidate();
    }

    fn completer(
        &self,
        state: &AppState,
        host_id: Option<core_model::HostId>,
    ) -> CmdResult<Completer> {
        let k = key(host_id);
        if let Some(e) = self.cache.lock().get(&k)
            && e.built.elapsed() < MAX_AGE
        {
            return Ok(e.completer.clone());
        }
        let (history, snippets) = state.with_vault(|v| {
            let history: term_intel::HistoryIndex = v
                .get_device_settings(&history_doc(host_id))?
                .and_then(|j| serde_json::from_value(j).ok())
                .unwrap_or_default();
            let snippets = v.list::<core_model::Snippet>()?;
            Ok((history, snippets))
        })?;
        let mut completer = Completer::new();
        completer.set_history(history);
        completer.set_snippets(&snippets);
        if let Some(recent) = self.recent.lock().get(&k) {
            for (cmd, ts) in recent {
                completer.history_mut().record(cmd, Some(*ts));
            }
        }
        self.cache.lock().insert(
            k,
            Entry {
                completer: completer.clone(),
                built: Instant::now(),
            },
        );
        Ok(completer)
    }
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// Where path suggestions come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PathSource {
    /// No listings (e.g. telnet or an unsaved host).
    None,
    /// This computer (local terminals).
    Local,
    /// The saved host, through an SFTP session that is already open.
    Remote,
}

/// The shell a terminal runs, as far as quoting goes (from its shell integration marks).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShellDialect {
    /// bash, zsh, fish and other Unix shells.
    #[default]
    Posix,
    /// Windows PowerShell or PowerShell 7.
    PowerShell,
    /// The Windows command prompt.
    Cmd,
}

impl From<ShellDialect> for term_intel::Dialect {
    fn from(d: ShellDialect) -> Self {
        match d {
            ShellDialect::Posix => Self::Posix,
            ShellDialect::PowerShell => Self::PowerShell,
            ShellDialect::Cmd => Self::Cmd,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompleteRequest {
    pub host_id: Option<String>,
    /// The input line at the prompt.
    pub line: String,
    /// Cursor position in UTF-16 code units, as JavaScript counts.
    pub cursor: u32,
    /// The shell's working directory (from OSC 7), for relative paths.
    pub cwd: Option<String>,
    pub paths: PathSource,
    /// The terminal session, so remote files are read on its own connection.
    #[serde(default)]
    pub session_id: Option<String>,
    /// The quoting rules of the shell (POSIX when unknown).
    #[serde(default)]
    pub shell: Option<ShellDialect>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CompletionKind {
    Path,
    Value,
    Subcommand,
    Option,
    Command,
    Snippet,
    History,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompletionItem {
    /// Text to type after deleting (already shell-quoted).
    pub text: String,
    pub label: String,
    pub description: Option<String>,
    pub kind: CompletionKind,
    /// Characters to delete before the cursor (Backspace presses).
    pub delete_before: u32,
    /// Characters to delete after the cursor (Delete presses).
    pub delete_after: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompletionList {
    /// Best first.
    pub items: Vec<CompletionItem>,
}

/// Byte offset of the UTF-16 position `cursor` in `line`, clamped to the line.
fn byte_offset(line: &str, cursor: u32) -> usize {
    let mut units = 0usize;
    for (i, c) in line.char_indices() {
        if units >= cursor as usize {
            return i;
        }
        units += c.len_utf16();
    }
    line.len()
}

fn chars(line: &str, from: usize, to: usize) -> u32 {
    line.get(from..to)
        .map_or(0, |s| u32::try_from(s.chars().count()).unwrap_or(u32::MAX))
}

fn kind(k: SuggestionKind) -> CompletionKind {
    match k {
        SuggestionKind::Path => CompletionKind::Path,
        SuggestionKind::Subcommand => CompletionKind::Subcommand,
        SuggestionKind::Option => CompletionKind::Option,
        SuggestionKind::Command => CompletionKind::Command,
        SuggestionKind::Snippet => CompletionKind::Snippet,
        SuggestionKind::History => CompletionKind::History,
        SuggestionKind::Value => CompletionKind::Value,
    }
}

/// Turns an engine result into keystroke-ready items. Suggestions with control characters are
/// left out: typing a newline would run the command, an escape sequence press other keys.
fn to_list(line: &str, cursor: usize, completion: Completion) -> CompletionList {
    let items = completion
        .suggestions
        .into_iter()
        .filter(|s| !s.text.chars().any(char::is_control) && !s.text.is_empty())
        .filter(|s| s.replace.start <= cursor && s.replace.end <= line.len())
        .map(|s| CompletionItem {
            delete_before: chars(line, s.replace.start, cursor),
            delete_after: chars(line, cursor, s.replace.end.max(cursor)),
            text: s.text,
            label: s.label,
            description: s.description,
            kind: kind(s.kind),
        })
        .collect();
    CompletionList { items }
}

/// Whether `p` is an absolute Windows path: `C:\\…`, `C:/…` or a UNC path `\\\\server\\…`.
pub(crate) fn is_windows_absolute(p: &str) -> bool {
    let b = p.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/'))
        || p.starts_with("\\\\")
}

/// Whether `p` starts like a UNC or device path once slashes are normalised: `\\\\server\\…`,
/// `//server/…`, `\\\\?\\…`, `\\\\.\\…`, `/\\…`. On Windows, looking at such a path connects to
/// the server (SMB, sending the user's NTLM credentials), so paths the terminal reports or
/// the user's line names are never one.
pub(crate) fn is_unc(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 2 && matches!(b[0], b'\\' | b'/') && matches!(b[1], b'\\' | b'/')
}

/// Whether `p` is in a WSL distribution (`\\\\wsl.localhost\\<distro>\\…`, `\\\\wsl$\\…`): the
/// UNC paths the app itself makes for a WSL terminal (see [`wsl_to_windows`]).
pub(crate) fn is_wsl_unc(p: &str) -> bool {
    let n = p.replace('/', "\\").to_ascii_lowercase();
    (n.starts_with(r"\\wsl.localhost\") || n.starts_with(r"\\wsl$\"))
        && !n.split('\\').any(|c| c == "..")
}

/// Whether `p` may be listed or read: not a UNC or device path, except a WSL distribution's.
fn is_local_path(p: &str) -> bool {
    !is_unc(p) || is_wsl_unc(p)
}

/// [`resolve_dir`] for PowerShell and cmd: drive paths, `\\dir` on the drive of the working
/// directory, `~\\` (PowerShell) and paths relative to the working directory. UNC and device
/// paths are not resolved (see [`is_unc`]), except a WSL distribution's.
fn resolve_windows_dir(dir: &str, cwd: Option<&str>, home: Option<&str>) -> Option<String> {
    if !is_local_path(dir) {
        return None;
    }
    let cwd = cwd.filter(|c| is_local_path(c));
    let join = |base: &str, rest: &str| {
        let base = base.trim_end_matches(['\\', '/']);
        if rest.is_empty() {
            format!("{base}\\")
        } else {
            format!("{base}\\{rest}")
        }
    };
    if is_windows_absolute(dir) {
        return Some(dir.to_owned());
    }
    let cwd = cwd.filter(|c| is_windows_absolute(c));
    if dir.starts_with(['\\', '/']) {
        // The root of the current drive.
        let drive = cwd?.get(..2).filter(|d| d.ends_with(':'))?;
        return Some(format!("{drive}{dir}"));
    }
    if dir == "~" || dir.starts_with("~\\") || dir.starts_with("~/") {
        return home.map(|h| join(h, dir[1..].trim_start_matches(['\\', '/'])));
    }
    if dir.starts_with('~') {
        return None;
    }
    cwd.map(|c| join(c, dir))
}

/// An MSYS / Git Bash path such as `/c/Users/me` as the Windows path `C:/Users/me`; other
/// paths are returned unchanged.
fn msys_to_windows(p: &str) -> String {
    let b = p.as_bytes();
    if b.len() >= 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && (b.len() == 2 || b[2] == b'/')
    {
        let rest = p.get(2..).unwrap_or_default();
        return format!(
            "{}:{}",
            (b[1] as char).to_ascii_uppercase(),
            if rest.is_empty() { "/" } else { rest }
        );
    }
    p.to_owned()
}

/// A path inside the WSL distribution `distro` as a Windows path: `/mnt/c/Users` is
/// `C:/Users`, other absolute paths are under `\\wsl.localhost\<distro>`; relative paths are
/// returned unchanged.
fn wsl_to_windows(p: &str, distro: &str) -> String {
    if let Some(rest) = p.strip_prefix("/mnt")
        && rest.starts_with('/')
    {
        let mapped = msys_to_windows(rest);
        if mapped != rest {
            return mapped;
        }
    }
    if p.starts_with('/') {
        return format!(r"\\wsl.localhost\{distro}{p}");
    }
    p.to_owned()
}

/// Lists a local directory for completion. Unlike the file browser's listing this reads only
/// what the directory listing itself reports (no extra `stat` per entry, except to see where a
/// link points), skips entries it cannot read and, on Windows, entries that are both hidden and
/// system files (the `My Documents`-style junctions in a user profile). Names with control
/// characters are skipped too: completing one would type them into the shell.
fn list_local(dir: &str) -> Option<Vec<PathEntry>> {
    if !is_local_path(dir) {
        return None;
    }
    let rd = std::fs::read_dir(dir).ok()?;
    let mut out = Vec::new();
    for de in rd.flatten().take(MAX_ENTRIES) {
        let Ok(name) = de.file_name().into_string() else {
            continue;
        };
        if name.chars().any(char::is_control) {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt as _;
            const HIDDEN_SYSTEM: u32 = 0x2 | 0x4;
            if de
                .metadata()
                .is_ok_and(|m| m.file_attributes() & HIDDEN_SYSTEM == HIDDEN_SYSTEM)
            {
                continue;
            }
        }
        let Ok(ft) = de.file_type() else { continue };
        let is_dir = if ft.is_symlink() {
            std::fs::metadata(de.path()).is_ok_and(|m| m.is_dir())
        } else {
            ft.is_dir()
        };
        out.push(PathEntry { name, is_dir });
    }
    Some(out)
}

/// The directory to list for `dir` as typed (see [`term_intel::NeedsPaths::dir`]), or `None`
/// when it cannot be resolved (relative without a known cwd, `~user/`).
fn resolve_dir(dir: &str, cwd: Option<&str>, home: Option<&str>) -> Option<String> {
    let join = |base: &str, rest: &str| {
        let base = base.trim_end_matches('/');
        if rest.is_empty() {
            if base.is_empty() {
                "/".to_owned()
            } else {
                base.to_owned()
            }
        } else {
            format!("{base}/{rest}")
        }
    };
    if dir.starts_with('/') {
        return Some(dir.to_owned());
    }
    if dir == "~" || dir.starts_with("~/") {
        return home.map(|h| join(h, dir.trim_start_matches('~').trim_start_matches('/')));
    }
    if dir.starts_with('~') {
        return None;
    }
    cwd.filter(|c| c.starts_with('/')).map(|c| join(c, dir))
}

/// The machine a request is about and how to read its files.
struct Machine {
    key: String,
    fs: Arc<dyn sftp_engine::FileSystem>,
    local: bool,
}

/// Whether the commands found on the machine are those of the shell. A POSIX shell on a
/// Windows computer (Git Bash, MSYS2, a WSL distribution) has its own `PATH`, not the
/// Windows one the app sees, so its commands are left unknown rather than guessed.
fn lists_commands(m: &Machine, dialect: term_intel::Dialect) -> bool {
    !(m.local && cfg!(windows) && !dialect.is_windows())
}

fn machine(
    completions: &CompletionState,
    files: &FilesState,
    paths: PathSource,
    session_id: Option<&str>,
    host_id: Option<&str>,
) -> Option<Machine> {
    match paths {
        PathSource::None => None,
        PathSource::Local => Some(Machine {
            key: "local".into(),
            fs: Arc::new(sftp_engine::Local),
            local: true,
        }),
        PathSource::Remote => {
            if let Some(sid) = session_id
                && let Some(fs) = completions.session_fs.lock().get(sid).cloned()
            {
                return Some(Machine {
                    key: format!("session:{sid}"),
                    fs,
                    local: false,
                });
            }
            let h = host_id?;
            files.cached(h).map(|fs| Machine {
                key: format!("host:{h}"),
                fs,
                local: false,
            })
        }
    }
}

/// `completion` again with the names in the directory it asked for (`needs`).
fn complete_entries(
    completer: &term_intel::Completer,
    line: &str,
    cursor: usize,
    now: i64,
    needs: &term_intel::NeedsPaths,
    entries: Vec<PathEntry>,
    mut completion: term_intel::Completion,
) -> term_intel::Completion {
    let entries: Vec<PathEntry> = entries
        .into_iter()
        .filter(|e| !needs.directories_only || e.is_dir)
        .filter(|e| !e.name.chars().any(char::is_control))
        .take(MAX_ENTRIES)
        .collect();
    let path = std::mem::take(&mut completion.command_path);
    let mut out = completer.complete_with_entries(line, cursor, now, &needs.dir, &entries);
    if out.command_path.is_empty() {
        out.command_path = path;
    }
    out
}

/// Whether two absolute directories are the same (a trailing slash aside).
fn same_dir(a: &str, b: &str) -> bool {
    let trim = |s: &str| {
        if s.len() > 1 {
            s.trim_end_matches('/').to_owned()
        } else {
            s.to_owned()
        }
    };
    trim(a) == trim(b)
}

/// Environment variable names of this app's process (values are left out: they may hold
/// secrets and are not needed to complete a name).
fn local_env_names() -> Vec<String> {
    std::env::vars_os()
        .filter_map(|(k, _)| k.into_string().ok())
        .collect()
}

/// Saved hosts as values for `ssh <host>` and similar.
fn vault_hosts(state: &AppState) -> Vec<term_intel::generators::Value> {
    state
        .with_vault(|v| Ok(v.list::<core_model::Host>()?))
        .unwrap_or_default()
        .into_iter()
        .map(|h| term_intel::generators::Value {
            value: h.address.clone(),
            description: Some(if h.label.is_empty() {
                "saved host".to_owned()
            } else {
                format!("saved host · {}", h.label)
            }),
        })
        .collect()
}

/// Suggestions for the input line at the prompt.
#[tauri::command]
#[specta::specta]
pub async fn term_complete(
    app: AppHandle,
    state: State<'_, AppState>,
    completions: State<'_, CompletionState>,
    files: State<'_, FilesState>,
    req: CompleteRequest,
) -> CmdResult<CompletionList> {
    if req.line.len() > MAX_LINE {
        return Ok(CompletionList::default());
    }
    let host_id = req
        .host_id
        .as_deref()
        .and_then(|h| uuid::Uuid::parse_str(h).ok())
        .map(core_model::HostId);
    let mut completer = completions.completer(&state, host_id)?;
    let dialect: term_intel::Dialect = req.shell.unwrap_or_default().into();
    completer.set_dialect(dialect);
    let machine = machine(
        &completions,
        &files,
        req.paths,
        req.session_id.as_deref(),
        req.host_id.as_deref(),
    );
    if let Some(m) = &machine {
        if lists_commands(m, dialect)
            && let Some(found) = completions.commands(&m.key, &m.fs, m.local, &app)
        {
            completer.set_command_set(found.set.clone());
        }
        if m.local {
            let names = local_env_names();
            completer.set_environment(names.iter().map(|n| (n.as_str(), None)));
        }
    }
    // The working directory comes from the terminal's output: never a UNC path (see `is_unc`).
    let cwd = req.cwd.as_deref().filter(|c| !is_unc(c));
    let line = req.line;
    let cursor = byte_offset(&line, req.cursor);
    let now = now_secs();
    let mut completion = completer.complete(&line, cursor, now);

    if let Some(needs) = completion.needs_paths.clone()
        && let Some(m) = &machine
    {
        let fs = m.fs.clone();
        let local = m.local;
        // A local WSL terminal lists its distribution's files.
        let wsl = req
            .session_id
            .as_deref()
            .and_then(|id| app.state::<crate::sessions::SessionManager>().get(id))
            .and_then(|(info, _)| info.wsl_distro);
        let listed = tokio::time::timeout(LIST_TIMEOUT, async {
            if is_unc(&needs.dir) {
                return None;
            }
            let home = if needs.dir.starts_with('~') && wsl.is_none() {
                fs.home().await.ok()
            } else {
                None
            };
            let dir = if dialect.is_windows() {
                resolve_windows_dir(&needs.dir, cwd, home.as_deref())?
            } else if local && cfg!(windows) {
                // A POSIX shell on Windows (Git Bash, MSYS2): `/c/Users` is `C:/Users`; in
                // WSL `/mnt/c/Users` is, and `/home` is `\\wsl.localhost\<distro>\home`.
                let to_windows = |p: &str| match wsl.as_deref() {
                    Some(distro) => wsl_to_windows(p, distro),
                    None => msys_to_windows(p),
                };
                let cwd = cwd.map(to_windows);
                resolve_windows_dir(&to_windows(&needs.dir), cwd.as_deref(), home.as_deref())?
            } else {
                resolve_dir(&needs.dir, cwd, home.as_deref())?
            };
            if local {
                return tokio::task::spawn_blocking(move || list_local(&dir))
                    .await
                    .ok()
                    .flatten();
            }
            let entries = fs.list(&dir).await.ok()?;
            Some(
                entries
                    .into_iter()
                    .map(|e| PathEntry {
                        is_dir: matches!(e.kind, sftp_engine::EntryKind::Dir),
                        name: e.name,
                    })
                    .collect::<Vec<_>>(),
            )
        })
        .await
        .ok()
        .flatten();
        if let Some(entries) = listed {
            completion =
                complete_entries(&completer, &line, cursor, now, &needs, entries, completion);
        }
    }
    // No listing (a session without SFTP): the shell's own report of its directory.
    if let Some(needs) = completion.needs_paths.clone()
        && let Some(sid) = req.session_id.as_deref()
        && let Some(reported) = completions.reported.lock().get(sid).cloned()
        && let Some(dir) = resolve_dir(&needs.dir, cwd, reported.home.as_deref())
        && same_dir(&dir, &reported.dir)
    {
        let entries = reported
            .entries
            .into_iter()
            .map(|(name, is_dir)| PathEntry { name, is_dir })
            .collect();
        completion = complete_entries(&completer, &line, cursor, now, &needs, entries, completion);
    }

    if let Some(kind) = completion.expected {
        let mut values: Vec<term_intel::generators::Value> = Vec::new();
        if let Some(m) = &machine {
            let generated = completions
                .values(&m.key, m.fs.as_ref(), cwd, kind, &completion.command_path)
                .await;
            values.extend(generated.iter().cloned());
        } else if kind == term_intel::ArgKind::Signal {
            values.extend(term_intel::generators::signals());
        }
        if kind == term_intel::ArgKind::Host {
            values.extend(vault_hosts(&state));
        }
        // Generator output (branch names, hosts, …) with control characters is not offered.
        values.retain(|v| !v.value.chars().any(char::is_control));
        if !values.is_empty() {
            completion.add_described(
                values
                    .iter()
                    .map(|v| (v.value.as_str(), v.description.as_deref())),
            );
        }
    }
    Ok(to_list(&line, cursor, completion))
}

/// Names of the commands that exist on the machine of a terminal (for syntax highlighting:
/// a command that is neither here nor a function/alias is shown as unknown).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KnownCommands {
    /// Sorted. Empty while the machine is still being searched.
    pub names: Vec<String>,
    /// The search finished (an empty list then really means nothing was found).
    pub complete: bool,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KnownCommandsRequest {
    pub host_id: Option<String>,
    pub session_id: Option<String>,
    pub paths: PathSource,
    /// The shell, whose builtins count as commands (POSIX when unknown).
    #[serde(default)]
    pub shell: Option<ShellDialect>,
}

/// The commands found on the machine of a terminal.
#[tauri::command]
#[specta::specta]
pub async fn term_commands(app: AppHandle, req: KnownCommandsRequest) -> KnownCommands {
    // Reads the vault and may parse the specs: not on the main thread.
    tauri::async_runtime::spawn_blocking(move || known_commands(&app, req))
        .await
        .unwrap_or_default()
}

fn known_commands(app: &AppHandle, req: KnownCommandsRequest) -> KnownCommands {
    let (state, completions, files) = (
        app.state::<AppState>(),
        app.state::<CompletionState>(),
        app.state::<FilesState>(),
    );
    let Some(m) = machine(
        &completions,
        &files,
        req.paths,
        req.session_id.as_deref(),
        req.host_id.as_deref(),
    ) else {
        return KnownCommands::default();
    };
    let dialect: term_intel::Dialect = req.shell.unwrap_or_default().into();
    if !lists_commands(&m, dialect) {
        return KnownCommands::default();
    }
    match completions.commands(&m.key, &m.fs, m.local, app) {
        Some(found) => {
            let mut names: Vec<String> = found.commands.iter().map(|c| c.name.clone()).collect();
            names.extend(
                term_intel::generators::shell_builtins(dialect)
                    .iter()
                    .map(|(n, _)| (*n).to_owned()),
            );
            names.extend(
                term_intel::generators::INTEGRATION_COMMANDS
                    .iter()
                    .map(|n| (*n).to_owned()),
            );
            // Commands the user ran before are known too (aliases and functions included),
            // except those typed into another shell (local terminals share their history).
            let host_id = req
                .host_id
                .as_deref()
                .and_then(|h| uuid::Uuid::parse_str(h).ok())
                .map(core_model::HostId);
            if let Ok(mut completer) = completions.completer(&state, host_id) {
                completer.set_dialect(dialect);
                completer.set_command_set(found.set.clone());
                names.extend(completer.history_commands());
            }
            names.extend(
                term_intel::SpecSet::builtin()
                    .names()
                    .into_iter()
                    .filter(|(_, s)| s.wrapper)
                    .map(|(n, _)| n.to_owned()),
            );
            names.sort();
            names.dedup();
            KnownCommands {
                names,
                complete: true,
            }
        }
        None => KnownCommands::default(),
    }
}

/// What the command-line highlighter needs to know about a command: its subcommands, and
/// the options that take a value (so that value is not mistaken for a subcommand).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommandShape {
    /// Subcommands, under every spelling.
    pub subcommands: BTreeMap<String, CommandShape>,
    /// Every spelling of the options that take a value.
    pub value_options: Vec<String>,
}

fn command_shape(spec: &term_intel::CommandSpec) -> CommandShape {
    CommandShape {
        subcommands: spec
            .subcommands
            .iter()
            .flat_map(|s| {
                let shape = command_shape(s);
                s.names.iter().map(move |n| (n.clone(), shape.clone()))
            })
            .collect(),
        value_options: spec
            .options
            .iter()
            .filter(|o| o.arg.is_some())
            .flat_map(|o| o.names.iter().cloned())
            .collect(),
    }
}

/// The shapes of the built-in commands that have subcommands (`git`, `docker`, `kubectl`, …),
/// by every spelling, so the terminal can colour subcommands as they are typed.
#[tauri::command]
#[specta::specta]
pub async fn term_command_shapes(shell: Option<ShellDialect>) -> BTreeMap<String, CommandShape> {
    let dialect: term_intel::Dialect = shell.unwrap_or_default().into();
    // The specs may still be parsed (see `prewarm_specs`): not on the main thread.
    tauri::async_runtime::spawn_blocking(move || command_shapes(dialect))
        .await
        .unwrap_or_default()
}

fn command_shapes(dialect: term_intel::Dialect) -> BTreeMap<String, CommandShape> {
    term_intel::SpecSet::for_dialect(dialect)
        .names()
        .into_iter()
        .filter(|(_, spec)| !spec.subcommands.is_empty())
        .map(|(name, spec)| (name.to_owned(), command_shape(spec)))
        .collect()
}

/// Parses the built-in command specs (several MB of JSON, parsed on first use) ahead of the
/// first terminal; on Windows also those of PowerShell and cmd.
pub fn prewarm_specs() {
    let _ = term_intel::SpecSet::builtin();
    if cfg!(windows) {
        let _ = term_intel::SpecSet::for_dialect(term_intel::Dialect::PowerShell);
        let _ = term_intel::SpecSet::for_dialect(term_intel::Dialect::Cmd);
    }
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TermContextRequest {
    pub host_id: Option<String>,
    pub session_id: Option<String>,
    pub paths: PathSource,
    /// The shell's working directory (from OSC 7).
    pub cwd: String,
}

/// What the terminal's context bar shows besides the directory.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TermContext {
    /// The git branch (or short commit id when detached) of the working directory.
    pub git_head: Option<String>,
}

/// Context for the terminal's status bar, read from the machine the shell runs on.
#[tauri::command]
#[specta::specta]
pub async fn term_context(
    completions: State<'_, CompletionState>,
    files: State<'_, FilesState>,
    req: TermContextRequest,
) -> CmdResult<TermContext> {
    let Some(m) = machine(
        &completions,
        &files,
        req.paths,
        req.session_id.as_deref(),
        req.host_id.as_deref(),
    ) else {
        return Ok(TermContext::default());
    };
    let absolute = req.cwd.starts_with('/')
        || (req.cwd.as_bytes().get(1) == Some(&b':') && req.cwd.as_bytes().get(2).is_some());
    // From the terminal's output: reading `//server/share` would connect to the server.
    if !absolute || is_unc(&req.cwd) || req.cwd.len() > 4096 {
        return Ok(TermContext::default());
    }
    let git_head = tokio::time::timeout(
        discover::VALUES_TIMEOUT,
        discover::git_head(m.fs.as_ref(), &req.cwd),
    )
    .await
    .ok()
    .flatten();
    Ok(TermContext { git_head })
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TermVitalsRequest {
    pub host_id: Option<String>,
    pub session_id: Option<String>,
    pub paths: PathSource,
    /// The shell's working directory: the disk shown is the one holding it.
    pub cwd: Option<String>,
}

/// Load, CPU, memory, disk and uptime of the machine a terminal runs on. Every part is
/// `None` when the machine does not tell (no `/proc`, no `statvfs` in its SFTP server).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TermVitals {
    pub load: Option<f64>,
    pub cpus: Option<u32>,
    /// Since the previous call for the same machine.
    pub cpu_percent: Option<f64>,
    pub memory_total: Option<f64>,
    pub memory_available: Option<f64>,
    pub disk_total: Option<f64>,
    pub disk_available: Option<f64>,
    pub uptime: Option<f64>,
}

/// The previous CPU sample per machine, for the CPU use between two calls.
static CPU_SAMPLES: std::sync::LazyLock<Mutex<HashMap<String, (u64, u64)>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// Host vitals for the context bar, read from `/proc` over the session's SFTP channel (or the
/// local file system): nothing is run on the machine.
#[tauri::command]
#[specta::specta]
pub async fn term_vitals(
    completions: State<'_, CompletionState>,
    files: State<'_, FilesState>,
    req: TermVitalsRequest,
) -> CmdResult<TermVitals> {
    use term_intel::vitals;
    let Some(m) = machine(
        &completions,
        &files,
        req.paths,
        req.session_id.as_deref(),
        req.host_id.as_deref(),
    ) else {
        return Ok(TermVitals::default());
    };
    let read = |path: &'static str| {
        let fs = Arc::clone(&m.fs);
        async move {
            tokio::time::timeout(
                discover::VALUES_TIMEOUT,
                discover::read_text(fs.as_ref(), path),
            )
            .await
            .ok()
            .flatten()
        }
    };
    // The disk of the working directory (an absolute path from the terminal's output).
    let disk_path = req
        .cwd
        .filter(|c| c.starts_with('/') && c.len() <= 4096 && !is_unc(c))
        .unwrap_or_else(|| "/".to_owned());
    let disk = async {
        tokio::time::timeout(discover::VALUES_TIMEOUT, m.fs.disk_usage(&disk_path))
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
    };
    let (loadavg, meminfo, stat, uptime, disk) = tokio::join!(
        read(vitals::LOADAVG),
        read(vitals::MEMINFO),
        read(vitals::STAT),
        read(vitals::UPTIME),
        disk,
    );
    let mem = meminfo.as_deref().and_then(vitals::memory);
    let times = stat.as_deref().and_then(vitals::cpu_times);
    let cpu_percent = times.and_then(|now| {
        let before = CPU_SAMPLES.lock().insert(m.key.clone(), now);
        before.and_then(|b| vitals::cpu_percent(b, now))
    });
    #[allow(clippy::cast_precision_loss)]
    let float = |v: u64| v as f64;
    Ok(TermVitals {
        load: loadavg.as_deref().and_then(vitals::load_1m),
        cpus: stat.as_deref().and_then(vitals::cpu_count),
        cpu_percent,
        memory_total: mem.map(|(t, _)| float(t)),
        memory_available: mem.map(|(_, a)| float(a)),
        disk_total: disk.map(|d| float(d.total)),
        disk_available: disk.map(|d| float(d.available)),
        uptime: uptime.as_deref().and_then(vitals::uptime).map(float),
    })
}

/// How risky a command line looks, with the reasons (see [`term_intel::risk`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TermRisk {
    /// `low`, `medium`, `high` or `critical`.
    pub level: String,
    pub reasons: Vec<String>,
}

/// Rates text about to be pasted or run at a prompt: a hint for a confirmation, never a
/// security boundary.
#[tauri::command]
#[specta::specta]
pub fn term_assess_risk(command: String) -> TermRisk {
    use term_intel::risk::{RiskLevel, assess_risk};
    let risk = assess_risk(&command);
    let level = match risk.level {
        RiskLevel::Low => "low",
        RiskLevel::Medium => "medium",
        RiskLevel::High => "high",
        RiskLevel::Critical => "critical",
    };
    TermRisk {
        level: level.to_owned(),
        reasons: risk.reasons,
    }
}

/// Marker the loaders print (as `OSC 633 ; P ; TermwireReady=<shell>`) once the remote shell
/// is ready to read the script without echoing it.
pub const INTEGRATION_READY: &str = term_intel::scripts::READY;
/// Base64 characters per line sent to the remote shell (well below the 1024-byte line limit
/// of a terminal in canonical mode on macOS).
const BOOTSTRAP_CHUNK: usize = 512;

/// How to load shell integration into a shell that is already running (e.g. over SSH),
/// without editing its dotfiles: the UI types [`Self::start`] (or, at a PowerShell prompt,
/// [`Self::powershell_start`]); the shell turns echo off, reports which shell it is and reads
/// lines until a lone `.`; the UI then sends the chunks for that shell, which are decoded and
/// evaluated. cmd has no script: the UI types [`Self::cmd`], which adds the marks to its
/// prompt.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationBootstrap {
    /// The line to type into bash, zsh or fish (starts with a space so most shells keep it out
    /// of history).
    pub start: String,
    /// The line to type into PowerShell.
    pub powershell_start: String,
    /// The line to type into cmd.exe.
    pub cmd: String,
    /// The marker reported back, see [`INTEGRATION_READY`].
    pub ready: String,
    /// Base64 lines of the bash script.
    pub bash: Vec<String>,
    /// Base64 lines of the zsh script.
    pub zsh: Vec<String>,
    /// Base64 lines of the fish script.
    pub fish: Vec<String>,
    /// Base64 lines of the PowerShell script.
    pub powershell: Vec<String>,
}

fn chunks(script: &str) -> Vec<String> {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(script);
    b64.as_bytes()
        .chunks(BOOTSTRAP_CHUNK)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect()
}

/// The bootstrap for loading shell integration into a running bash, zsh, fish, PowerShell or
/// cmd, in session `session_id`: the scripts carry the session's nonce (sent with echo off),
/// so the command lines they report are trusted.
#[tauri::command]
#[specta::specta]
pub fn term_integration_bootstrap(
    app: AppHandle,
    sessions: State<'_, crate::sessions::SessionManager>,
    session_id: String,
) -> IntegrationBootstrap {
    bootstrap(
        &sessions.nonce(&session_id).unwrap_or_default(),
        script_options(&app, &sessions, &session_id),
    )
}

/// Sends the integration script for `shell` (as the loader reported it: `bash`, `zsh`, `fish`
/// or `powershell`) into session `session_id`, after the loader typed from
/// [`term_integration_bootstrap`] answered: base64 lines, then a lone `.`. Unlike the scripts
/// in the bootstrap, this one carries the session's terminal control key (for `tw`) and, where
/// program resume is on, starts with its resume token: neither passes through the UI. Returns
/// `false` for a shell without a script (the lone `.` is sent all the same, so the loader
/// stops reading).
#[tauri::command]
#[specta::specta]
pub fn term_integration_send(
    app: AppHandle,
    sessions: State<'_, crate::sessions::SessionManager>,
    session_id: String,
    shell: String,
) -> CmdResult<bool> {
    use term_intel::scripts::{Shell, resume_token_line, script_with_control};
    let kind = match shell.as_str() {
        "bash" => Some(Shell::Bash),
        "zsh" => Some(Shell::Zsh),
        "fish" => Some(Shell::Fish),
        "powershell" => Some(Shell::PowerShell),
        _ => None,
    };
    let ssh = sessions
        .get(&session_id)
        .is_some_and(|(info, _)| matches!(info.kind, "ssh" | "quick"));
    let options = term_intel::scripts::ScriptOptions {
        // PowerShell has no listings (its servers have SFTP or are this computer).
        list: ssh && kind != Some(Shell::PowerShell),
        ..script_options(&app, &sessions, &session_id)
    };
    let nonce = sessions.nonce(&session_id).unwrap_or_default();
    let control = sessions.control(&session_id);
    // Programs on a server open links through Termwire ($BROWSER is termwire-browser, which
    // PowerShell does not get), unless turned off in Settings → AI agents.
    let agent = app
        .state::<std::sync::Arc<crate::agent::AgentState>>()
        .settings();
    let browser = ssh && kind != Some(Shell::PowerShell) && agent.open_links && agent.set_browser;
    let mut text = String::new();
    if let Some(kind) = kind {
        let script = script_with_control(
            kind,
            &nonce,
            options,
            control.as_ref().and_then(|c| {
                if browser {
                    c.vars_with_links()
                } else {
                    c.vars()
                }
            }),
        );
        // The resume token goes into the shell's environment first.
        let token = sessions
            .resume_token(&session_id)
            .and_then(|t| resume_token_line(kind, &t));
        let script = format!("{}{script}", token.unwrap_or_default());
        for line in chunks(&script) {
            text.push_str(&line);
            text.push('\n');
        }
    }
    text.push_str(".\n");
    sessions.send(&session_id, crate::sessions::Input::Data(text.into_bytes()))?;
    Ok(kind.is_some())
}

/// The options of the integration script for session `session_id`.
fn script_options(
    app: &AppHandle,
    sessions: &crate::sessions::SessionManager,
    session_id: &str,
) -> term_intel::scripts::ScriptOptions {
    let kind = sessions.get(session_id).map(|(info, _)| info.kind);
    // SSH sessions report directory listings, for completing file names without SFTP.
    let ssh = kind.is_some_and(|k| matches!(k, "ssh" | "quick"));
    // A local terminal on Windows runs through ConPTY, which paints the screen (WSL's shell is
    // loaded this way).
    let paints = cfg!(windows) && kind == Some("local");
    let prefs: crate::prefs::TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    term_intel::scripts::ScriptOptions {
        list: ssh,
        prompt: prefs.prompt == crate::prefs::PromptStyle::Termwire,
        editor: prefs.block_rendering,
        paints,
    }
}

fn bootstrap(nonce: &str, options: term_intel::scripts::ScriptOptions) -> IntegrationBootstrap {
    use term_intel::scripts::{self, Shell, script_for};
    // PowerShell has no listings (its servers have SFTP or are this computer).
    let powershell = term_intel::scripts::ScriptOptions {
        list: false,
        ..options
    };
    IntegrationBootstrap {
        start: scripts::posix_loader(),
        powershell_start: scripts::powershell_loader(),
        cmd: scripts::cmd_loader(),
        ready: INTEGRATION_READY.to_owned(),
        bash: chunks(&script_for(Shell::Bash, nonce, options)),
        zsh: chunks(&script_for(Shell::Zsh, nonce, options)),
        fish: chunks(&script_for(Shell::Fish, nonce, options)),
        powershell: chunks(&script_for(Shell::PowerShell, nonce, powershell)),
    }
}

/// Rebuilds completers whenever the vault reports a change to what they read: snippets and
/// command histories. Everything else (session logs starting and ending, the open tabs saved
/// as settings, hosts) changes nothing they use.
pub fn watch_vault(app: &AppHandle) {
    use tauri::Listener as _;
    let handle = app.clone();
    app.listen(crate::commands::entities::VAULT_CHANGED, move |event| {
        if affects_completers(event.payload()) {
            handle.state::<CompletionState>().invalidate();
        }
    });
}

/// Whether a [`crate::commands::entities::VaultChanged`] payload (or a
/// [`crate::commands::entities::SettingsChanged`] one) is about something completers read.
fn affects_completers(payload: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(payload) else {
        return true;
    };
    let field = |f: &str| v.get(f).and_then(serde_json::Value::as_str);
    match field("kind") {
        // Without a kind it may be anything.
        Some("snippet" | "package" | "history") | None => true,
        // A settings document without a name may be any of them.
        Some("settings") => field("name").is_none_or(|n| {
            n == crate::commands::logs::HISTORY
                || n.starts_with(&format!("{}-", crate::commands::logs::HISTORY))
        }),
        Some(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_changes_to_what_completers_read_rebuild_them() {
        for payload in [
            r#"{"kind":"snippet"}"#,
            r#"{"kind":"history"}"#,
            r#"{"kind":"settings"}"#,
            r#"{"kind":"settings","name":"history"}"#,
            r#"{"kind":"settings","name":"history-7d8e"}"#,
            "not json",
        ] {
            assert!(affects_completers(payload), "{payload}");
        }
        for payload in [
            r#"{"kind":"log"}"#,
            r#"{"kind":"host"}"#,
            r#"{"kind":"settings","name":"tabs"}"#,
            r#"{"kind":"settings","name":"historyView"}"#,
        ] {
            assert!(!affects_completers(payload), "{payload}");
        }
    }

    #[test]
    fn command_shapes_list_subcommands_and_value_options() {
        let shapes = command_shapes(term_intel::Dialect::Posix);
        let git = &shapes["git"];
        assert!(git.value_options.contains(&"-C".to_owned()));
        let commit = &git.subcommands["commit"];
        assert!(commit.value_options.contains(&"--message".to_owned()));
        assert!(shapes["kubectl"].subcommands.contains_key("get"));
        // Commands without subcommands are left out.
        assert!(!shapes.contains_key("ls"));
        // PowerShell's own specs have no subcommands, but the POSIX ones it builds on do.
        assert!(
            command_shapes(term_intel::Dialect::Cmd)
                .values()
                .all(|s| !s.subcommands.is_empty())
        );
    }

    #[test]
    fn utf16_cursor_maps_to_bytes() {
        let line = "cd ä🙂x";
        // c d ␠ ä 🙂(2 units) x
        assert_eq!(byte_offset(line, 0), 0);
        assert_eq!(byte_offset(line, 3), 3);
        assert_eq!(byte_offset(line, 4), 5);
        assert_eq!(byte_offset(line, 6), 9);
        assert_eq!(byte_offset(line, 7), 10);
        assert_eq!(byte_offset(line, 99), line.len());
    }

    #[test]
    fn items_count_characters_to_delete() {
        let completer = Completer::new();
        let line = "git chx";
        let cursor = "git ch".len();
        let list = to_list(line, cursor, completer.complete(line, cursor, 0));
        let checkout = list
            .items
            .iter()
            .find(|i| i.text.starts_with("checkout"))
            .expect("git subcommands are suggested");
        assert_eq!(checkout.kind, CompletionKind::Subcommand);
        assert_eq!(checkout.delete_before, 2);
        // The engine replaces the word up to the cursor, so nothing after it is deleted.
        assert_eq!(checkout.delete_after, 0);
    }

    #[test]
    fn deletions_count_code_points() {
        let line = "cat ä🙂.txt";
        assert_eq!(chars(line, 4, line.len()), 6);
        assert_eq!(chars(line, 4, 4), 0);
        // A range inside a character is treated as nothing to delete rather than a panic.
        assert_eq!(chars(line, 5, 6), 0);
    }

    #[test]
    fn multi_line_suggestions_are_left_out() {
        let mut completer = Completer::new();
        completer
            .history_mut()
            .record("echo one\necho two", Some(0));
        completer.history_mut().record("echo three", Some(0));
        let list = to_list("ech", 3, completer.complete("ech", 3, 0));
        assert!(list.items.iter().any(|i| i.text == "echo three"));
        assert!(list.items.iter().all(|i| !i.text.contains('\n')));
    }

    #[test]
    fn directories_resolve_against_cwd_and_home() {
        assert_eq!(resolve_dir("/etc/", None, None).as_deref(), Some("/etc/"));
        assert_eq!(
            resolve_dir("", Some("/home/u"), None).as_deref(),
            Some("/home/u")
        );
        assert_eq!(
            resolve_dir("src/", Some("/home/u/"), None).as_deref(),
            Some("/home/u/src/")
        );
        assert_eq!(
            resolve_dir("~/", None, Some("/home/u")).as_deref(),
            Some("/home/u")
        );
        assert_eq!(
            resolve_dir("~/a/", None, Some("/home/u")).as_deref(),
            Some("/home/u/a/")
        );
        assert_eq!(resolve_dir("src/", None, None), None);
        assert_eq!(resolve_dir("~bob/", None, Some("/home/u")), None);
        assert_eq!(resolve_dir("src/", Some("relative"), None), None);
    }

    #[test]
    fn windows_directories_resolve() {
        let cwd = Some(r"C:\Users\me");
        let home = Some(r"C:\Users\me");
        let r = |d: &str| resolve_windows_dir(d, cwd, home);
        assert_eq!(r("").as_deref(), Some(r"C:\Users\me\"));
        assert_eq!(r(r"src\").as_deref(), Some(r"C:\Users\me\src\"));
        assert_eq!(r(r"..\").as_deref(), Some(r"C:\Users\me\..\"));
        assert_eq!(r(r"D:\x\").as_deref(), Some(r"D:\x\"));
        assert_eq!(r("D:/x/").as_deref(), Some("D:/x/"));
        assert_eq!(r(r"\Windows\").as_deref(), Some(r"C:\Windows\"));
        // UNC and device paths would connect to a server (and send NTLM credentials).
        for unc in [
            r"\\srv\share\",
            "//srv/share/",
            r"/\srv\share\",
            r"\\?\UNC\srv\share\",
            r"\\.\pipe\",
            "//?/C:/",
            r"\\wsl.localhost\..\srv\share\",
        ] {
            assert_eq!(r(unc), None, "{unc}");
        }
        assert_eq!(
            resolve_windows_dir("src\\", Some(r"\\srv\share"), None),
            None
        );
        assert_eq!(
            resolve_windows_dir(r"D:\x\", Some("//srv/share"), None).as_deref(),
            Some(r"D:\x\")
        );
        assert!(list_local(r"\\srv\share").is_none() && list_local("//srv/share").is_none());
        assert_eq!(r(r"~\").as_deref(), Some(r"C:\Users\me\"));
        assert_eq!(r(r"~\Desktop\").as_deref(), Some(r"C:\Users\me\Desktop\"));
        assert_eq!(resolve_windows_dir("src\\", None, None), None);
        assert_eq!(resolve_windows_dir("src\\", Some("/home/u"), None), None);
    }

    #[test]
    fn msys_paths_map_to_drives() {
        assert_eq!(msys_to_windows("/c/Users/me"), "C:/Users/me");
        assert_eq!(msys_to_windows("/d"), "D:/");
        assert_eq!(msys_to_windows("/usr/bin"), "/usr/bin");
        assert_eq!(msys_to_windows("src/"), "src/");
        assert_eq!(
            resolve_windows_dir("src/", Some(&msys_to_windows("/c/Users/me")), None).as_deref(),
            Some(r"C:/Users/me\src/")
        );
    }

    #[test]
    fn wsl_paths_map_to_drives_and_the_distribution() {
        assert_eq!(wsl_to_windows("/mnt/c/Users/me", "Ubuntu"), "C:/Users/me");
        assert_eq!(wsl_to_windows("/mnt/d", "Ubuntu"), "D:/");
        assert_eq!(
            wsl_to_windows("/home/me/src/", "Ubuntu"),
            r"\\wsl.localhost\Ubuntu/home/me/src/"
        );
        assert_eq!(
            wsl_to_windows("/mnt/wsl/x", "Ubuntu"),
            r"\\wsl.localhost\Ubuntu/mnt/wsl/x"
        );
        assert_eq!(wsl_to_windows("src/", "Ubuntu"), "src/");
        assert_eq!(
            resolve_windows_dir("src/", Some(&wsl_to_windows("/home/me", "Ubuntu")), None)
                .as_deref(),
            Some(r"\\wsl.localhost\Ubuntu/home/me\src/")
        );
    }

    #[test]
    fn local_listing_reports_directories() {
        let dir = std::env::temp_dir().join(format!("vp-list-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap_or_default();
        std::fs::write(dir.join("file.txt"), "x").unwrap_or_default();
        // Not offered: completing it would press Enter.
        #[cfg(unix)]
        std::fs::write(dir.join("evil\rtouch pwned"), "x").unwrap_or_default();
        let mut entries = list_local(&dir.to_string_lossy()).unwrap_or_default();
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        let got: Vec<(&str, bool)> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.is_dir))
            .collect();
        assert_eq!(got, [("file.txt", false), ("sub", true)]);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(list_local(&dir.to_string_lossy()).is_none());
    }

    #[test]
    fn a_reported_listing_completes_file_names() {
        // What the shell of a session without SFTP reported for its working directory.
        let listing = term_intel::listing::parse_listing(
            b"n1;/home/me;/home/me;AGENTS.md;MACHINE.md;src/",
            "n1",
        )
        .expect("a listing");
        let completer = Completer::new();
        let line = "cat ";
        let first = completer.complete(line, line.len(), 0);
        let needs = first.needs_paths.clone().expect("paths needed");
        let dir = resolve_dir(&needs.dir, Some("/home/me/"), listing.home.as_deref())
            .expect("a directory");
        assert!(same_dir(&dir, &listing.dir));
        let entries = listing
            .entries
            .into_iter()
            .map(|(name, is_dir)| PathEntry { name, is_dir })
            .collect();
        let done = complete_entries(&completer, line, line.len(), 0, &needs, entries, first);
        let labels: Vec<&str> = done.suggestions.iter().map(|s| s.label.as_str()).collect();
        assert!(labels.contains(&"AGENTS.md"), "{labels:?}");
        assert!(labels.contains(&"src/"), "{labels:?}");
        assert!(done.needs_paths.is_none());
    }

    #[test]
    fn bootstrap_round_trips_the_scripts() {
        use base64::Engine as _;
        // Random per run (not a hard-coded value).
        let nonce = uuid::Uuid::now_v7().simple().to_string();
        let nonce = nonce.as_str();
        let b = bootstrap(
            nonce,
            term_intel::scripts::ScriptOptions {
                list: false,
                prompt: true,
                editor: true,
                paints: false,
            },
        );
        assert!(b.start.starts_with(' '));
        assert!(b.start.ends_with('\r'));
        assert_eq!(b.start.matches('\r').count(), 1);
        assert!(!b.start.contains('\n'));
        assert!(b.start.contains("TermwireReady=%s"));
        assert!(b.powershell_start.starts_with(' ') && b.powershell_start.ends_with('\r'));
        assert!(b.powershell_start.contains("TermwireReady=powershell"));
        // cmd expands a line's variables before running it, so its loader
        // sets a default PROMPT on one line and wraps it on the next.
        assert!(b.cmd.starts_with(" if not defined PROMPT ") && b.cmd.ends_with('\r'));
        assert_eq!(b.cmd.matches('\r').count(), 2);
        for start in [&b.start, &b.powershell_start] {
            assert_eq!(start.matches('\r').count(), 1);
        }
        for start in [&b.start, &b.powershell_start, &b.cmd] {
            assert!(!start.contains('\n'));
            assert!(start.len() < 1024, "fits a terminal line");
        }
        let typed = |shell, list| {
            let options = term_intel::scripts::ScriptOptions {
                list,
                prompt: true,
                editor: true,
                paints: false,
            };
            let script = term_intel::scripts::script_for(shell, nonce, options);
            script.split_once('\n').unwrap_or_default().1.to_owned()
        };
        use term_intel::scripts::Shell;
        for (lines, script) in [
            (&b.bash, typed(Shell::Bash, false)),
            (&b.zsh, typed(Shell::Zsh, false)),
            (&b.fish, typed(Shell::Fish, false)),
            (&b.powershell, typed(Shell::PowerShell, false)),
        ] {
            assert!(lines.iter().all(|l| l.len() <= BOOTSTRAP_CHUNK && l != "."));
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(lines.concat())
                .unwrap_or_default();
            let decoded = String::from_utf8_lossy(&decoded);
            // The nonce goes in the script, never in the echoed start line.
            let (set, rest) = decoded.split_once('\n').unwrap_or_default();
            assert!(set.contains(term_intel::scripts::ENABLE_VAR) && set.contains(nonce));
            // Termwire draws the prompt and edits the line: the scripts are told so.
            assert!(set.contains(term_intel::scripts::PROMPT_VAR));
            assert!(set.contains(term_intel::scripts::EDITOR_VAR));
            assert_eq!(rest, script);
        }
        assert!(!b.start.contains(nonce) && !b.powershell_start.contains(nonce));
    }

    #[test]
    fn recorded_commands_survive_invalidation() {
        let state = CompletionState::default();
        state.record(None, "make deploy");
        state.invalidate();
        let recent: Vec<String> = state.recent.lock()[""]
            .iter()
            .map(|(c, _)| c.clone())
            .collect();
        assert_eq!(recent, ["make deploy"]);
        state.stored(None);
        assert!(state.recent.lock().is_empty());
        state.record(None, "  ");
        assert!(state.recent.lock().is_empty());
    }

    #[test]
    fn forgotten_commands_leave_the_recent_ones() {
        let state = CompletionState::default();
        state.record(None, "make deploy");
        state.record(None, "rm -rf build");
        state.forget(None, "rm -rf build");
        let recent: Vec<String> = state.recent(None).into_iter().map(|(c, _)| c).collect();
        assert_eq!(recent, ["make deploy"]);
    }
}
