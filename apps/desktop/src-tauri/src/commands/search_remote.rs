// SPDX-License-Identifier: GPL-3.0-or-later
//! "Find in files" and "Go to file" on hosts, run by the server's own tools over an exec
//! channel of the SSH connection instead of walking the tree over SFTP.
//!
//! Which tools a server has is asked once per connection: ripgrep (`rg`, which also honours
//! `.gitignore` like the walk on this device), else `find` with GNU `grep`. Without them, or
//! when the command cannot run or fails before reporting anything, [`search`] and [`list`]
//! return `None` and the caller walks the tree over SFTP as before.
//!
//! The search pattern and the folder are user input: they reach the server only as
//! single-quoted words of an `sh` script read from stdin, after `--` (or as the folder `cd`
//! changes to), so nothing in them is expanded or read as an option. Output is NUL-separated
//! (`grep -Z`, `rg --files --null`, `find -print0`) or JSON (`rg --json`), so file names may
//! hold spaces, colons and line breaks; bytes that are not UTF-8 are decoded lossily.
//!
//! The tools only find candidate lines: matches are taken from those lines with the same
//! regular expression as everywhere else, so columns, previews, whole-word and case rules and
//! the result limit are exactly those of the walk. Include and exclude globs are applied to
//! the results too (simple exclude names are also given to the tools, to skip those folders).

use crate::commands::files::FsSource;
use crate::commands::remote_sh::{self, sh_quote, sh_words};
use crate::commands::search::{
    MAX_REMOTE_FILE, SKIP_DIRS, SearchMatch, SearchQuery, find_in_line, regex_source,
};
use container_engine::exec::Exec;
use globset::GlobSet;
use parking_lot::Mutex;
use regex::Regex;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// Folders `find` (and so `grep`) also leave out: they read no ignore files, which is how
/// ripgrep and the walk on this device skip build output.
const UNIGNORED_SKIP: &[&str] = &["target"];
/// Longest a record of output may get (a JSON line of `rg`, a matching line of `grep`).
const MAX_RECORD: usize = 8 * 1024 * 1024;
const MAX_STDERR: usize = 16 * 1024;
/// Matches sent together, and how long matches wait for more before they are sent.
const BATCH: usize = 256;
const FLUSH_AFTER: Duration = Duration::from_millis(60);
/// How often a running search looks at its cancel flag while the server is quiet.
const POLL: Duration = Duration::from_millis(100);
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const START_TIMEOUT: Duration = Duration::from_secs(15);
/// "Go to file" cannot be cancelled: it stops here with what it has.
const LIST_TIMEOUT: Duration = Duration::from_mins(1);
/// Connections whose tools are remembered.
const MAX_CACHED: usize = 64;

/// The search tools a server has.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Tools {
    /// ripgrep with `--no-require-git` (11.0 or later).
    pub rg: bool,
    /// GNU grep.
    pub grep: bool,
    /// GNU grep built with `-P` (Perl-compatible regular expressions).
    pub pcre: bool,
    /// A `find` with `-print0`, `-size Nc` and `-exec … {} +`.
    pub find: bool,
}

/// Asks which tools there are; prints a marker first so a server without `sh` is told apart.
const PROBE: &str = r#"echo termwire-probe
case "$(rg --no-config --no-require-git --version 2>/dev/null </dev/null)" in ripgrep*) echo rg;; esac
case "$(grep --version 2>/dev/null </dev/null)" in *GNU*) echo grep;; esac
if printf 'ab\n' | grep -qP 'a(?=b)' >/dev/null 2>&1; then echo pcre; fi
if find /dev/null -prune -o -type f -size -2c -exec true '{}' + -o -print0 >/dev/null 2>&1 </dev/null; then echo find; fi
"#;

fn parse_probe(out: &[u8]) -> Tools {
    let text = String::from_utf8_lossy(out);
    let mut lines = text.lines().map(str::trim);
    if !lines.any(|l| l == "termwire-probe") {
        return Tools::default();
    }
    let mut t = Tools::default();
    for l in lines {
        match l {
            "rg" => t.rg = true,
            "grep" => t.grep = true,
            "pcre" => t.pcre = true,
            "find" => t.find = true,
            _ => {}
        }
    }
    t
}

/// The tools where programs run (by source and [`Exec::key`]: a connection, a container).
#[derive(Default)]
pub(crate) struct ToolCache(Mutex<HashMap<(String, String), Tools>>);

fn source_key(source: &FsSource) -> String {
    match source {
        FsSource::Local => "local".to_owned(),
        FsSource::Remote { host_id } => format!("host:{host_id}"),
        FsSource::Session { session_id } => format!("session:{session_id}"),
        FsSource::Container { place, container } => format!(
            "container:{}",
            crate::commands::containers::container_key(place, container)
        ),
    }
}

/// The tools where `exec` runs programs, asked once per connection (and container).
async fn tools(cache: &ToolCache, source: &FsSource, exec: &dyn Exec) -> Tools {
    let key = (source_key(source), exec.key());
    if let Some(t) = cache.0.lock().get(&key) {
        return *t;
    }
    let opts = container_engine::exec::ExecOptions {
        max_output: 64 * 1024,
        stdin: Some(PROBE.as_bytes().to_vec()),
        timeout: Some(PROBE_TIMEOUT),
        env: Vec::new(),
    };
    let t = match exec.output(&remote_sh::sh_s(), opts).await {
        Ok(out) => parse_probe(&out.stdout),
        // The server does not run commands for this login (e.g. SFTP only).
        Err(container_engine::exec::ExecError::Refused(_)) => Tools::default(),
        Err(e) => {
            // Possibly passing (a timeout, too many channels): ask again next time.
            tracing::debug!("search tools probe failed: {e}");
            return Tools::default();
        }
    };
    tracing::debug!(?t, "search tools");
    let mut cache = cache.0.lock();
    if cache.len() >= MAX_CACHED {
        cache.clear();
    }
    cache.insert(key, t);
    t
}

// --- Commands -----------------------------------------------------------------------------------

/// What runs a search.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Searcher {
    Rg,
    /// `find` running GNU `grep` on the files it finds.
    Grep,
}

/// What lists files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lister {
    Rg,
    Find,
}

fn searcher(t: Tools, q: &SearchQuery) -> Option<Searcher> {
    if t.rg {
        return Some(Searcher::Rg);
    }
    // grep runs in the C locale: it folds only ASCII case, and its `-P` dialect is close to
    // but not the same as ours (lines it finds are checked with ours; lines it misses are not).
    let folds = q.case_sensitive || q.pattern.is_ascii();
    (t.grep && t.find && folds && (!q.regex || t.pcre)).then_some(Searcher::Grep)
}

fn lister(t: Tools) -> Option<Lister> {
    if t.rg {
        Some(Lister::Rg)
    } else if t.find {
        Some(Lister::Find)
    } else {
        None
    }
}

/// Exclude globs the tools can apply themselves: plain names (no `/`, `**`, classes or
/// alternatives), which mean "anything named so" to them as to [`crate::commands::search`].
fn plain_names(list: &str) -> Vec<String> {
    list.split(',')
        .map(|s| s.trim().trim_start_matches("./").trim_end_matches('/'))
        .filter(|p| {
            !p.is_empty()
                && !p.contains("**")
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "._-*?+@%=~ ".contains(c))
        })
        .map(str::to_owned)
        .collect()
}

/// `find`'s test for the folders (and files) to leave out: `( -name a -o -name b … ) -prune`.
fn prune(names: &[String]) -> Vec<String> {
    let mut args = vec!["(".to_owned()];
    let all = SKIP_DIRS
        .iter()
        .chain(UNIGNORED_SKIP)
        .map(|s| (*s).to_owned());
    for (i, name) in all.chain(names.iter().cloned()).enumerate() {
        if i > 0 {
            args.push("-o".to_owned());
        }
        args.extend(["-name".to_owned(), name]);
    }
    args.extend([")".to_owned(), "-prune".to_owned(), "-o".to_owned()]);
    args
}

/// ripgrep's options shared by searching and listing.
fn rg_common(exclude: &[String]) -> Vec<String> {
    let mut args: Vec<String> = [
        "--no-config",
        "--no-messages",
        "--hidden",
        "--no-require-git",
        "--color=never",
    ]
    .map(str::to_owned)
    .to_vec();
    for name in SKIP_DIRS
        .iter()
        .map(|s| (*s).to_owned())
        .chain(exclude.iter().cloned())
    {
        args.push("--glob".to_owned());
        args.push(format!("!{name}"));
    }
    args
}

/// The command line searching for `q` in the current folder.
fn search_argv(s: Searcher, q: &SearchQuery) -> Vec<String> {
    let exclude = plain_names(&q.exclude);
    match s {
        Searcher::Rg => {
            let mut args = vec!["rg".to_owned(), "--json".to_owned()];
            args.extend(rg_common(&exclude));
            args.push(format!("--max-filesize={MAX_REMOTE_FILE}"));
            args.push(
                if q.case_sensitive {
                    "--case-sensitive"
                } else {
                    "--ignore-case"
                }
                .into(),
            );
            args.extend(["--".to_owned(), regex_source(q), ".".to_owned()]);
            args
        }
        Searcher::Grep => {
            let mut args = vec!["find".to_owned(), ".".to_owned()];
            args.extend(prune(&exclude));
            args.extend(
                ["-type", "f", "-size"]
                    .map(str::to_owned)
                    .into_iter()
                    .chain([format!("-{}c", MAX_REMOTE_FILE + 1)]),
            );
            // -n line numbers, -H file names, -I no binary files, -Z NUL after names, -s no
            // messages about unreadable files.
            args.extend(["-exec", "grep", "-nHIZs", "--color=never"].map(str::to_owned));
            args.push(if q.regex { "-P" } else { "-F" }.to_owned());
            if !q.case_sensitive {
                args.push("-i".to_owned());
            }
            args.extend(["--".to_owned(), q.pattern.clone()]);
            args.extend(["{}", "+"].map(str::to_owned));
            args
        }
    }
}

/// The command line listing the files of the current folder.
fn list_argv(l: Lister) -> Vec<String> {
    match l {
        Lister::Rg => {
            let mut args = vec!["rg".to_owned(), "--files".to_owned(), "--null".to_owned()];
            args.extend(rg_common(&[]));
            args.extend(["--".to_owned(), ".".to_owned()]);
            args
        }
        Lister::Find => {
            let mut args = vec!["find".to_owned(), ".".to_owned()];
            args.extend(prune(&[]));
            args.extend(["-type", "f", "-print0"].map(str::to_owned));
            args
        }
    }
}

/// The script (for `sh -s`) running `argv` in folder `root`. Tool settings that could come
/// from the login environment are cleared; every word is quoted.
fn script(root: &str, argv: &[String]) -> String {
    format!(
        "unset RIPGREP_CONFIG_PATH GREP_OPTIONS GREP_COLOR GREP_COLORS POSIXLY_CORRECT\n\
         LC_ALL=C; export LC_ALL\n\
         cd -- {} || exit 125\n\
         exec {} </dev/null\n",
        sh_quote(root),
        sh_words(argv)
    )
}

// --- Output -------------------------------------------------------------------------------------

/// Output that grew past [`MAX_RECORD`] without completing a record.
#[derive(Debug, PartialEq, Eq)]
struct TooLong;

/// Splits output into records ended by `sep`, across chunks.
#[derive(Default)]
struct Records {
    buf: Vec<u8>,
}

impl Records {
    fn push(&mut self, data: &[u8], sep: u8, mut each: impl FnMut(&[u8])) -> Result<(), TooLong> {
        self.buf.extend_from_slice(data);
        let mut start = 0;
        while let Some(i) = self.buf[start..].iter().position(|&b| b == sep) {
            each(&self.buf[start..start + i]);
            start += i + 1;
        }
        self.buf.drain(..start);
        if self.buf.len() > MAX_RECORD {
            return Err(TooLong);
        }
        Ok(())
    }
}

/// A line a tool found.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Hit {
    /// As printed: relative to the folder searched, usually starting with `./`.
    path: Vec<u8>,
    /// 1-based.
    line: u64,
    /// The line, possibly with its line break.
    text: Vec<u8>,
}

/// Parses `grep -nHZ` output: `path NUL line-number : text LF`, across chunks.
#[derive(Default)]
struct GrepOutput {
    buf: Vec<u8>,
}

impl GrepOutput {
    fn push(&mut self, data: &[u8], out: &mut Vec<Hit>) -> Result<(), TooLong> {
        self.buf.extend_from_slice(data);
        let mut start = 0;
        loop {
            let rest = &self.buf[start..];
            // The name ends at NUL (it may hold line breaks); the line at the next LF.
            let Some(nul) = rest.iter().position(|&b| b == 0) else {
                break;
            };
            let Some(lf) = rest[nul..].iter().position(|&b| b == b'\n') else {
                break;
            };
            let body = &rest[nul + 1..nul + lf];
            let colon = body.iter().position(|&b| b == b':');
            let number = colon.and_then(|c| std::str::from_utf8(&body[..c]).ok()?.parse().ok());
            if let (Some(c), Some(line)) = (colon, number) {
                out.push(Hit {
                    path: rest[..nul].to_vec(),
                    line,
                    text: body[c + 1..].to_vec(),
                });
            }
            start += nul + lf + 1;
        }
        self.buf.drain(..start);
        if self.buf.len() > MAX_RECORD {
            return Err(TooLong);
        }
        Ok(())
    }
}

/// Text or bytes in `rg --json` output.
#[derive(Deserialize)]
struct RgData {
    text: Option<String>,
    /// Base64, for what is not UTF-8.
    bytes: Option<String>,
}

impl RgData {
    fn into_bytes(self) -> Option<Vec<u8>> {
        use base64::Engine as _;
        match (self.text, self.bytes) {
            (Some(t), _) => Some(t.into_bytes()),
            (None, Some(b)) => base64::engine::general_purpose::STANDARD.decode(b).ok(),
            (None, None) => None,
        }
    }
}

#[derive(Deserialize)]
struct RgStats {
    searches: u64,
}

#[derive(Default, Deserialize)]
struct RgFields {
    path: Option<RgData>,
    lines: Option<RgData>,
    line_number: Option<u64>,
    stats: Option<RgStats>,
}

#[derive(Deserialize)]
struct RgMessage {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    data: RgFields,
}

/// What a line of `rg --json` output says.
#[derive(Debug, PartialEq, Eq)]
enum RgEvent {
    Hit(Hit),
    /// The final summary: how many files were searched.
    Searched(u64),
}

fn parse_rg_line(line: &[u8]) -> Option<RgEvent> {
    let msg: RgMessage = serde_json::from_slice(line).ok()?;
    match msg.kind.as_str() {
        "match" => Some(RgEvent::Hit(Hit {
            path: msg.data.path?.into_bytes()?,
            line: msg.data.line_number?,
            text: msg.data.lines?.into_bytes()?,
        })),
        "summary" => Some(RgEvent::Searched(msg.data.stats?.searches)),
        _ => None,
    }
}

/// A path printed by a tool, relative to the folder searched (`./src/a.ts` → `src/a.ts`).
fn tool_path(raw: &[u8]) -> Option<String> {
    let p = String::from_utf8_lossy(raw);
    let rel = p.strip_prefix("./").unwrap_or(&p).trim_start_matches('/');
    if rel.is_empty() || rel == "." {
        return None;
    }
    // The tools skip these already; a folder of that name is never reported.
    let mut parts = rel.split('/');
    parts.next_back();
    if parts.any(|d| SKIP_DIRS.contains(&d)) {
        return None;
    }
    Some(rel.to_owned())
}

// --- Running ------------------------------------------------------------------------------------

/// Something a running command did.
#[derive(Debug)]
enum Chunk {
    Out(Vec<u8>),
    Err(Vec<u8>),
    /// It exited (`None`: by a signal).
    Exit(Option<u32>),
}

/// A running command.
trait Proc {
    /// What it did next; `None` once it is gone. Must be cancel-safe.
    async fn next(&mut self) -> Option<Chunk>;
    /// Stops it, if it is still running.
    async fn stop(self);
}

impl Proc for container_engine::exec::Events {
    async fn next(&mut self) -> Option<Chunk> {
        use container_engine::exec::Event as ShellEvent;
        loop {
            match container_engine::exec::Events::next(self).await? {
                ShellEvent::Data(d) => return Some(Chunk::Out(d)),
                ShellEvent::ExtendedData { data, .. } => return Some(Chunk::Err(data)),
                ShellEvent::ExitStatus(c) => return Some(Chunk::Exit(Some(c))),
                ShellEvent::ExitSignal { .. } => return Some(Chunk::Exit(None)),
                _ => {}
            }
        }
    }

    async fn stop(self) {
        self.kill().await;
    }
}

/// Starts `script` where `exec` runs programs.
async fn start(exec: &dyn Exec, script: &str) -> Option<container_engine::exec::Events> {
    match tokio::time::timeout(
        START_TIMEOUT,
        exec.events(&remote_sh::sh_s(), Some(script.as_bytes())),
    )
    .await
    {
        Ok(Ok(events)) => Some(events),
        Ok(Err(e)) => {
            tracing::debug!("remote search did not start: {e}");
            None
        }
        Err(_) => None,
    }
}

/// Where and what a search looks for, and what it keeps.
pub(crate) struct Target<'a> {
    pub root: &'a str,
    pub re: &'a Regex,
    pub include: Option<&'a GlobSet>,
    pub exclude: Option<&'a GlobSet>,
    /// Most matches reported.
    pub max: usize,
}

impl Target<'_> {
    /// The matches on a line a tool found (none in files the globs leave out), at most
    /// `budget`, added to `out`.
    fn matches(&self, hit: &Hit, budget: usize, out: &mut Vec<SearchMatch>) {
        let Some(rel) = tool_path(&hit.path) else {
            return;
        };
        if self.exclude.is_some_and(|g| g.is_match(&rel))
            || self.include.is_some_and(|g| !g.is_match(&rel))
        {
            return;
        }
        let base = self.root.trim_end_matches('/');
        let path = format!("{base}/{rel}");
        let text = String::from_utf8_lossy(&hit.text);
        let mut line = text.strip_suffix('\n').unwrap_or(&text);
        line = line.strip_suffix('\r').unwrap_or(line);
        if hit.line == 1 {
            line = line.strip_prefix('\u{feff}').unwrap_or(line);
        }
        let number = u32::try_from(hit.line).unwrap_or(u32::MAX);
        find_in_line(self.re, &path, number, line, budget, out);
    }
}

/// How a search on a server ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Searched {
    /// Files searched (ripgrep), or files with matches (grep).
    pub files: u32,
    pub matches: usize,
    pub truncated: bool,
    pub cancelled: bool,
}

/// Whether grep's messages say something went wrong (not just unreadable files).
fn grep_failed(stderr: &[u8]) -> bool {
    String::from_utf8_lossy(stderr).lines().any(|l| {
        let l = l.trim();
        !l.is_empty()
            && !l.ends_with("Permission denied")
            && !l.ends_with("No such file or directory")
    })
}

/// Reads a search's output, sending matches to `emit` in batches. `None` when the command
/// failed before anything was sent (then the caller searches another way).
async fn run_search<P: Proc>(
    mut proc: P,
    searcher: Searcher,
    target: &Target<'_>,
    cancel: &AtomicBool,
    emit: &mut impl FnMut(Vec<SearchMatch>) -> bool,
) -> Option<Searched> {
    let mut json = Records::default();
    let mut grep = GrepOutput::default();
    let mut hits = Vec::new();
    let mut pending: Vec<SearchMatch> = Vec::new();
    let mut total = 0usize;
    let mut sent = 0usize;
    let mut with_matches: HashSet<Vec<u8>> = HashSet::new();
    let mut searched = None;
    let mut exit = None;
    let mut stderr = Vec::new();
    let mut broken = false;
    let mut last_sent = Instant::now();
    let mut flush = |pending: &mut Vec<SearchMatch>, sent: &mut usize| {
        if pending.is_empty() {
            return;
        }
        *sent += pending.len();
        if !emit(std::mem::take(pending)) {
            // Nobody is listening any more.
            cancel.store(true, Ordering::Relaxed);
        }
    };
    loop {
        if cancel.load(Ordering::Relaxed) || total >= target.max {
            break;
        }
        let chunk = tokio::select! {
            c = proc.next() => c,
            () = tokio::time::sleep(POLL) => {
                // The server is quiet: send what waits.
                flush(&mut pending, &mut sent);
                last_sent = Instant::now();
                continue;
            }
        };
        let Some(chunk) = chunk else {
            break;
        };
        let data = match chunk {
            Chunk::Out(d) => d,
            Chunk::Err(d) => {
                let room = MAX_STDERR.saturating_sub(stderr.len());
                stderr.extend_from_slice(&d[..d.len().min(room)]);
                continue;
            }
            Chunk::Exit(c) => {
                exit = Some(c);
                continue;
            }
        };
        let parsed = match searcher {
            Searcher::Rg => json.push(&data, b'\n', |line| match parse_rg_line(line) {
                Some(RgEvent::Hit(h)) => hits.push(h),
                Some(RgEvent::Searched(n)) => searched = Some(n),
                None => {}
            }),
            Searcher::Grep => grep.push(&data, &mut hits),
        };
        if parsed.is_err() {
            broken = true;
            break;
        }
        for hit in hits.drain(..) {
            if total >= target.max {
                break;
            }
            let before = pending.len();
            target.matches(&hit, target.max - total + before, &mut pending);
            if pending.len() > before {
                total += pending.len() - before;
                with_matches.insert(hit.path);
            }
        }
        if pending.len() >= BATCH || last_sent.elapsed() >= FLUSH_AFTER || total >= target.max {
            flush(&mut pending, &mut sent);
            last_sent = Instant::now();
        }
    }
    flush(&mut pending, &mut sent);
    proc.stop().await;
    let stopped = cancel.load(Ordering::Relaxed);
    let ran = match searcher {
        Searcher::Rg => searched.is_some(),
        Searcher::Grep => matches!(exit, Some(Some(0 | 1))) && !grep_failed(&stderr),
    };
    if !(sent > 0 || stopped || total >= target.max || (ran && !broken)) {
        tracing::debug!(
            ?exit,
            stderr = %String::from_utf8_lossy(&stderr),
            "remote search failed"
        );
        return None;
    }
    let files = searched.unwrap_or(with_matches.len() as u64);
    Some(Searched {
        files: u32::try_from(files).unwrap_or(u32::MAX),
        matches: total,
        truncated: total >= target.max,
        cancelled: stopped && total < target.max,
    })
}

/// Reads a listing's output: paths relative to the folder, at most `limit`, and whether there
/// are more. `None` when the command failed without listing anything.
async fn run_list<P: Proc>(
    mut proc: P,
    lister: Lister,
    limit: usize,
    timeout: Duration,
) -> Option<(Vec<String>, bool)> {
    let deadline = tokio::time::Instant::now() + timeout;
    let mut records = Records::default();
    let mut files = Vec::new();
    let mut exit = None;
    let mut truncated = false;
    let mut broken = false;
    while files.len() < limit {
        let Ok(chunk) = tokio::time::timeout_at(deadline, proc.next()).await else {
            truncated = true;
            break;
        };
        match chunk {
            None => break,
            Some(Chunk::Out(d)) => {
                let pushed = records.push(&d, 0, |p| {
                    if let Some(rel) = tool_path(p) {
                        files.push(rel);
                    }
                });
                if pushed.is_err() {
                    broken = true;
                    break;
                }
            }
            Some(Chunk::Err(_)) => {}
            Some(Chunk::Exit(c)) => exit = Some(c),
        }
    }
    if files.len() >= limit {
        files.truncate(limit);
        truncated = true;
    }
    proc.stop().await;
    let ok = match lister {
        // ripgrep exits with 1 when there are no files.
        Lister::Rg => matches!(exit, Some(Some(0 | 1))),
        Lister::Find => exit == Some(Some(0)),
    };
    if files.is_empty() && !truncated && (broken || !ok) {
        return None;
    }
    Some((files, truncated))
}

// --- Entry points -------------------------------------------------------------------------------

/// Searches on the server of `q.source` (streaming matches to `emit`). `None` when the server
/// cannot: nothing was sent then, and the caller searches over SFTP.
pub(crate) async fn search(
    app: &AppHandle,
    cache: &ToolCache,
    q: &SearchQuery,
    target: &Target<'_>,
    cancel: &AtomicBool,
    mut emit: impl FnMut(Vec<SearchMatch>) -> bool,
) -> Option<Searched> {
    // Arguments cannot hold NUL.
    if q.root.contains('\0') || q.pattern.contains('\0') {
        return None;
    }
    if !q.regex && q.pattern.contains('\n') {
        // Text with a line break is on no line.
        return Some(Searched {
            files: 0,
            matches: 0,
            truncated: false,
            cancelled: false,
        });
    }
    let exec = remote_sh::exec(app, &q.source).await.ok().flatten()?;
    let s = searcher(tools(cache, &q.source, exec.as_ref()).await, q)?;
    let proc = start(exec.as_ref(), &script(&q.root, &search_argv(s, q))).await?;
    run_search(proc, s, target, cancel, &mut emit).await
}

/// The files under `root` on the server of `source` (relative paths, unsorted), at most
/// `limit`, and whether there are more. `None` when the server cannot list them.
pub(crate) async fn list(
    app: &AppHandle,
    cache: &ToolCache,
    source: &FsSource,
    root: &str,
    limit: usize,
) -> Option<(Vec<String>, bool)> {
    if root.contains('\0') {
        return None;
    }
    let exec = remote_sh::exec(app, source).await.ok().flatten()?;
    let l = lister(tools(cache, source, exec.as_ref()).await)?;
    let proc = start(exec.as_ref(), &script(root, &list_argv(l))).await?;
    run_list(proc, l, limit, LIST_TIMEOUT).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::search::{globs, matcher};
    use std::collections::VecDeque;
    use std::path::Path;

    fn q(pattern: &str, regex: bool, case: bool, word: bool) -> SearchQuery {
        SearchQuery {
            source: FsSource::Remote {
                host_id: "h".into(),
            },
            root: "/srv/app".into(),
            pattern: pattern.into(),
            regex,
            case_sensitive: case,
            whole_word: word,
            include: String::new(),
            exclude: String::new(),
            max_results: None,
        }
    }

    /// Output replayed from a list.
    struct Fake(VecDeque<Chunk>);

    impl Fake {
        fn new(out: &[&[u8]], exit: Option<u32>, stderr: &str) -> Self {
            let mut c: VecDeque<Chunk> = out.iter().map(|o| Chunk::Out(o.to_vec())).collect();
            if !stderr.is_empty() {
                c.push_back(Chunk::Err(stderr.as_bytes().to_vec()));
            }
            c.push_back(Chunk::Exit(exit));
            Self(c)
        }
    }

    impl Proc for Fake {
        async fn next(&mut self) -> Option<Chunk> {
            self.0.pop_front()
        }
        async fn stop(self) {}
    }

    /// A script run by `sh` on this device, as a server would.
    struct LocalSh {
        child: tokio::process::Child,
        out: tokio::process::ChildStdout,
        exited: bool,
    }

    impl LocalSh {
        async fn start(script: &str) -> Self {
            use std::process::Stdio;
            use tokio::io::AsyncWriteExt as _;
            let mut child = tokio::process::Command::new("sh")
                .arg("-s")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .expect("sh runs");
            let mut stdin = child.stdin.take().expect("stdin");
            stdin.write_all(script.as_bytes()).await.expect("script");
            drop(stdin);
            let out = child.stdout.take().expect("stdout");
            Self {
                child,
                out,
                exited: false,
            }
        }
    }

    impl Proc for LocalSh {
        async fn next(&mut self) -> Option<Chunk> {
            use tokio::io::AsyncReadExt as _;
            if self.exited {
                return None;
            }
            let mut buf = vec![0u8; 64 * 1024];
            match self.out.read(&mut buf).await {
                Ok(n) if n > 0 => {
                    buf.truncate(n);
                    Some(Chunk::Out(buf))
                }
                _ => {
                    self.exited = true;
                    let status = self.child.wait().await.ok();
                    let code = status.and_then(|s| s.code());
                    Some(Chunk::Exit(code.and_then(|c| u32::try_from(c).ok())))
                }
            }
        }
        async fn stop(mut self) {
            let _ = self.child.kill().await;
        }
    }

    fn rg_match(path: &str, line: u64, text: &str) -> Vec<u8> {
        let v = serde_json::json!({
            "type": "match",
            "data": {
                "path": {"text": path},
                "lines": {"text": text},
                "line_number": line,
                "absolute_offset": 0,
                "submatches": [],
            }
        });
        format!("{v}\n").into_bytes()
    }

    const SUMMARY: &[u8] =
        b"{\"type\":\"summary\",\"data\":{\"elapsed_total\":{},\"stats\":{\"searches\":7}}}\n";

    async fn run(
        searcher: Searcher,
        query: &SearchQuery,
        max: usize,
        proc: impl Proc,
    ) -> (Option<Searched>, Vec<SearchMatch>) {
        let re = matcher(query).expect("re");
        let include = globs(&query.include).expect("globs");
        let exclude = globs(&query.exclude).expect("globs");
        let target = Target {
            root: &query.root,
            re: &re,
            include: include.as_ref(),
            exclude: exclude.as_ref(),
            max,
        };
        let mut got = Vec::new();
        let mut emit = |batch: Vec<SearchMatch>| {
            got.extend(batch);
            true
        };
        let cancel = AtomicBool::new(false);
        let done = run_search(proc, searcher, &target, &cancel, &mut emit).await;
        (done, got)
    }

    #[test]
    fn reads_the_probe() {
        let t = parse_probe(b"termwire-probe\nrg\ngrep\nfind\n");
        assert_eq!(
            t,
            Tools {
                rg: true,
                grep: true,
                pcre: false,
                find: true
            }
        );
        // No `sh` (or something else answering): nothing.
        assert_eq!(parse_probe(b"rg\ngrep\n"), Tools::default());
        assert_eq!(parse_probe(b""), Tools::default());
    }

    #[test]
    fn picks_a_searcher() {
        let all = Tools {
            rg: true,
            grep: true,
            pcre: true,
            find: true,
        };
        let grep = Tools { rg: false, ..all };
        assert_eq!(
            searcher(all, &q("x", true, false, false)),
            Some(Searcher::Rg)
        );
        assert_eq!(
            searcher(grep, &q("x", true, false, false)),
            Some(Searcher::Grep)
        );
        let no_pcre = Tools {
            pcre: false,
            ..grep
        };
        assert_eq!(searcher(no_pcre, &q("x", true, true, false)), None);
        assert_eq!(
            searcher(no_pcre, &q("x", false, true, false)),
            Some(Searcher::Grep)
        );
        // grep folds only ASCII case in the C locale.
        assert_eq!(searcher(grep, &q("wörld", false, false, false)), None);
        assert_eq!(
            searcher(grep, &q("wörld", false, true, false)),
            Some(Searcher::Grep)
        );
        assert_eq!(
            searcher(
                Tools {
                    find: false,
                    ..grep
                },
                &q("x", false, true, false)
            ),
            None
        );
        assert_eq!(lister(grep), Some(Lister::Find));
        assert_eq!(lister(Tools::default()), None);
    }

    #[test]
    fn only_plain_exclude_names_go_to_the_tools() {
        assert_eq!(
            plain_names("*.min.js, docs/, src/x, a{b,c}, **/y, ./dist/, [ab], !z, ,"),
            vec!["*.min.js", "docs", "dist"]
        );
    }

    #[test]
    fn user_text_is_only_ever_a_quoted_argument() {
        let hostile = [
            "$(touch /tmp/pwned)",
            "`touch /tmp/pwned`",
            "'; rm -rf ~; '",
            "a\nrm -rf ~",
            "--pre=sh",
            "-e",
        ];
        for p in hostile {
            for s in [Searcher::Rg, Searcher::Grep] {
                let mut query = q(p, false, true, false);
                query.root = format!("/srv/{p}");
                let argv = search_argv(s, &query);
                let at = argv.iter().position(|a| a == "--").expect("--");
                let pattern = if s == Searcher::Rg {
                    regex_source(&query)
                } else {
                    p.to_owned()
                };
                assert_eq!(argv[at + 1], pattern, "the pattern follows --");
                let text = script(&query.root, &argv);
                assert!(text.contains(&format!(" {} ", sh_quote(&pattern))));
                assert!(text.contains(&format!("cd -- {} ||", sh_quote(&query.root))));
                // Outside quotes the script is only our own words.
                let mut outside = String::new();
                let mut quoted = false;
                let mut chars = text.chars();
                while let Some(c) = chars.next() {
                    if c == '\'' {
                        quoted = !quoted;
                    } else if !quoted && c == '\\' {
                        // An escaped quote between quoted parts (`'\''`).
                        assert_eq!(chars.next(), Some('\''));
                    } else if !quoted {
                        outside.push(c);
                    }
                }
                assert!(
                    !outside.contains('$') && !outside.contains('`'),
                    "{outside}"
                );
                assert!(!outside.contains("rm") && !outside.contains("touch"));
            }
        }
        let argv = search_argv(Searcher::Rg, &q("x", true, false, true));
        assert!(argv.contains(&"--ignore-case".to_owned()));
        assert!(argv.contains(&r"\b(?:x)\b".to_owned()));
        assert!(argv.contains(&"!node_modules".to_owned()));
        let argv = search_argv(Searcher::Grep, &q("x", false, true, false));
        assert!(argv.contains(&"-F".to_owned()) && !argv.contains(&"-i".to_owned()));
        assert!(argv.contains(&format!("-{}c", MAX_REMOTE_FILE + 1)));
    }

    #[test]
    fn splits_grep_output_across_chunks() {
        let out: &[u8] = b"./a b:c.ts\x0012:x: needle\n./new\nline.txt\x003:needle\r\n\
./bad\x00no-number\n./lat\x001:caf\xe9\n";
        let mut whole = Vec::new();
        GrepOutput::default().push(out, &mut whole).expect("parsed");
        let mut bytewise = Vec::new();
        let mut p = GrepOutput::default();
        for b in out {
            p.push(&[*b], &mut bytewise).expect("parsed");
        }
        assert_eq!(whole, bytewise);
        assert_eq!(
            whole,
            vec![
                Hit {
                    path: b"./a b:c.ts".to_vec(),
                    line: 12,
                    text: b"x: needle".to_vec()
                },
                Hit {
                    path: b"./new\nline.txt".to_vec(),
                    line: 3,
                    text: b"needle\r".to_vec()
                },
                Hit {
                    path: b"./lat".to_vec(),
                    line: 1,
                    text: b"caf\xe9".to_vec()
                },
            ]
        );
        let mut p = GrepOutput::default();
        let huge = vec![b'x'; MAX_RECORD + 1];
        assert_eq!(p.push(&huge, &mut Vec::new()), Err(TooLong));
        let mut r = Records::default();
        assert_eq!(r.push(&huge, 0, |_| {}), Err(TooLong));
    }

    #[test]
    fn parses_ripgrep_json() {
        assert_eq!(
            parse_rg_line(&rg_match("./a:b c", 4, "x needle\n")),
            Some(RgEvent::Hit(Hit {
                path: b"./a:b c".to_vec(),
                line: 4,
                text: b"x needle\n".to_vec()
            }))
        );
        // Not UTF-8: base64 bytes.
        let line = br#"{"type":"match","data":{"path":{"bytes":"Li9s/2F0"},"lines":{"bytes":"Y2Fm6SBuZWVkbGUK"},"line_number":2,"absolute_offset":9,"submatches":[]}}"#;
        assert_eq!(
            parse_rg_line(line),
            Some(RgEvent::Hit(Hit {
                path: b"./l\xffat".to_vec(),
                line: 2,
                text: b"caf\xe9 needle\n".to_vec()
            }))
        );
        assert_eq!(
            parse_rg_line(SUMMARY.trim_ascii_end()),
            Some(RgEvent::Searched(7))
        );
        assert_eq!(
            parse_rg_line(br#"{"type":"begin","data":{"path":{"text":"./a"}}}"#),
            None
        );
        assert_eq!(parse_rg_line(b"not json"), None);
        assert_eq!(parse_rg_line(br#"{"type":"match","data":{}}"#), None);
    }

    #[tokio::test]
    async fn keeps_matches_like_the_walk() {
        let mut query = q("needle", false, false, true);
        query.exclude = "skip".into();
        query.include = "*.ts, *.txt".into();
        let mut out = Vec::new();
        out.extend(rg_match(
            "./src/a.ts",
            1,
            "\u{feff}NEEDLE needles needle\r\n",
        ));
        out.extend(rg_match("./skip/b.ts", 1, "needle\n"));
        out.extend(rg_match("./c.md", 1, "needle\n"));
        out.extend(rg_match("./node_modules/x/d.ts", 1, "needle\n"));
        out.extend(rg_match("./e f.txt", 9, "a needle\n"));
        out.extend_from_slice(SUMMARY);
        // Split mid-record.
        let (a, b) = out.split_at(37);
        let proc = Fake::new(&[a, b], Some(0), "");
        let (done, got) = run(Searcher::Rg, &query, 100, proc).await;
        let done = done.expect("served");
        let found: Vec<(&str, u32, u32, &str)> = got
            .iter()
            .map(|m| (m.path.as_str(), m.line, m.column, m.preview.as_str()))
            .collect();
        assert_eq!(
            found,
            vec![
                ("/srv/app/src/a.ts", 1, 1, "NEEDLE needles needle"),
                ("/srv/app/src/a.ts", 1, 16, "NEEDLE needles needle"),
                ("/srv/app/e f.txt", 9, 3, "a needle"),
            ]
        );
        assert_eq!(
            done,
            Searched {
                files: 7,
                matches: 3,
                truncated: false,
                cancelled: false
            }
        );

        // The result limit.
        let out = rg_match("./a", 1, "needle needle needle\n");
        let (done, got) = run(Searcher::Rg, &q("needle", false, true, false), 2, {
            Fake::new(&[&out, &out], None, "")
        })
        .await;
        assert_eq!(got.len(), 2);
        let done = done.expect("served");
        assert!(done.truncated && !done.cancelled);
    }

    #[tokio::test]
    async fn falls_back_when_the_tool_fails() {
        let query = q("needle", false, true, false);
        // `sh` cannot run the tool.
        let (done, _) = run(Searcher::Rg, &query, 9, Fake::new(&[], Some(127), "")).await;
        assert_eq!(done, None);
        // ripgrep refused the pattern: no summary.
        let (done, _) = run(Searcher::Rg, &query, 9, Fake::new(&[], Some(2), "error")).await;
        assert_eq!(done, None);
        // Errors on some files, but the search ran.
        let (done, _) = run(Searcher::Rg, &query, 9, Fake::new(&[SUMMARY], Some(2), "")).await;
        assert_eq!(done.map(|d| d.matches), Some(0));
        // grep: nothing found.
        let (done, _) = run(Searcher::Grep, &query, 9, Fake::new(&[], Some(1), "")).await;
        assert_eq!(done.map(|d| d.files), Some(0));
        let unreadable = "find: './x': Permission denied\n";
        let (done, _) = run(
            Searcher::Grep,
            &query,
            9,
            Fake::new(&[], Some(1), unreadable),
        )
        .await;
        assert!(done.is_some());
        let bad = "grep: unmatched parentheses\n";
        let (done, _) = run(Searcher::Grep, &query, 9, Fake::new(&[], Some(1), bad)).await;
        assert_eq!(done, None);
        let (done, _) = run(Searcher::Grep, &query, 9, Fake::new(&[], None, "")).await;
        assert_eq!(done, None);
        // Matches were sent: no second search, whatever happened next.
        let out = b"./a\x001:needle\n";
        let (done, got) = run(Searcher::Grep, &query, 9, Fake::new(&[out], Some(2), bad)).await;
        assert_eq!((done.map(|d| d.files), got.len()), (Some(1), 1));
    }

    #[tokio::test]
    async fn stops_when_cancelled_or_unheard() {
        let query = q("needle", false, true, false);
        let re = matcher(&query).expect("re");
        let target = Target {
            root: "/r",
            re: &re,
            include: None,
            exclude: None,
            max: 99,
        };
        let out = b"./a\x001:needle\n";
        let cancel = AtomicBool::new(true);
        let done = run_search(
            Fake::new(&[out], Some(0), ""),
            Searcher::Grep,
            &target,
            &cancel,
            &mut |_| true,
        )
        .await
        .expect("a cancelled search is done");
        assert!(done.cancelled);
        let cancel = AtomicBool::new(false);
        let done = run_search(
            Fake::new(&[out, out], Some(0), ""),
            Searcher::Grep,
            &target,
            &cancel,
            &mut |_| false,
        )
        .await
        .expect("done");
        assert!(done.cancelled);
        assert!(cancel.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn lists_files() {
        let out: &[u8] = b"./a b\x00./x\ny\x00./node_modules/z\x00./c:d\x00";
        let (files, truncated) = run_list(Fake::new(&[out], Some(0), ""), Lister::Find, 9, POLL)
            .await
            .expect("listed");
        assert_eq!(files, vec!["a b", "x\ny", "c:d"]);
        assert!(!truncated);
        let (files, truncated) = run_list(Fake::new(&[out], Some(1), ""), Lister::Find, 2, POLL)
            .await
            .expect("listed");
        assert_eq!((files.len(), truncated), (2, true));
        assert!(
            run_list(Fake::new(&[], Some(127), ""), Lister::Find, 9, POLL)
                .await
                .is_none()
        );
        assert!(
            run_list(Fake::new(&[], Some(1), ""), Lister::Rg, 9, POLL)
                .await
                .is_some_and(|(f, _)| f.is_empty())
        );
    }

    // --- End to end: the generated scripts run by `sh` on this device -------------------------

    fn local_tools() -> Tools {
        let out = std::process::Command::new("sh")
            .args(["-c", PROBE])
            .output()
            .map(|o| o.stdout)
            .unwrap_or_default();
        parse_probe(&out)
    }

    /// A folder like a project on a server; returns its path (with a quote and spaces).
    fn project(tmp: &Path) -> String {
        let root = tmp.join("it's a $(dir)");
        let w = |rel: &str, data: &[u8]| {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().expect("parent")).expect("mkdir");
            std::fs::write(p, data).expect("write");
        };
        w(
            "src/a b:c.ts",
            b"const needle = 1;\nNEEDLE again\nneedles\n",
        );
        w("src/new\nline.txt", b"x needle\n");
        w(".hidden/h.md", b"needle hidden\n");
        w("node_modules/m/i.js", b"needle\n");
        w(".git/config", b"needle\n");
        w("target/debug/x.rs", b"needle\n");
        w(".gitignore", b"target/\n");
        let mut big = b"needle\n".to_vec();
        big.resize(MAX_REMOTE_FILE as usize + 10, b'x');
        w("big.txt", &big);
        w("bin.dat", b"needle\0\x01\x02");
        w("latin1.txt", b"caf\xe9 needle\n");
        w("crlf.txt", b"needle\r\n");
        w("docs/guide.md", b"needle\n");
        root.to_str().expect("utf-8").to_owned()
    }

    async fn search_locally(s: Searcher, query: &SearchQuery) -> Vec<(String, u32, u32)> {
        let proc = LocalSh::start(&script(&query.root, &search_argv(s, query))).await;
        let (done, got) = run(s, query, 1000, proc).await;
        assert!(done.is_some(), "{s:?} ran");
        let mut found: Vec<(String, u32, u32)> = got
            .into_iter()
            .map(|m| {
                let rel = m.path[query.root.len() + 1..].to_owned();
                (rel, m.line, m.column)
            })
            .collect();
        found.sort();
        found
    }

    fn searchers(t: Tools) -> Vec<Searcher> {
        let mut v = Vec::new();
        if t.rg {
            v.push(Searcher::Rg);
        }
        if t.grep && t.find && t.pcre {
            v.push(Searcher::Grep);
        }
        if v.is_empty() {
            eprintln!("neither ripgrep nor GNU grep with -P is installed: skipped");
        }
        v
    }

    #[tokio::test]
    async fn generated_searches_run_on_a_real_shell() {
        if cfg!(windows) {
            return;
        }
        let tmp = tempfile::tempdir().expect("tmp");
        let root = project(tmp.path());
        let marker = tmp.path().join("pwned");
        for s in searchers(local_tools()) {
            let mut query = q("needle", false, false, true);
            query.root = root.clone();
            let own = |r: &str, l, c| (r.to_owned(), l, c);
            assert_eq!(
                search_locally(s, &query).await,
                vec![
                    own(".hidden/h.md", 1, 1),
                    own("crlf.txt", 1, 1),
                    own("docs/guide.md", 1, 1),
                    own("latin1.txt", 1, 6),
                    own("src/a b:c.ts", 1, 7),
                    own("src/a b:c.ts", 2, 1),
                    own("src/new\nline.txt", 1, 3),
                ],
                "{s:?}"
            );
            query.include = "*.md".into();
            query.exclude = "docs".into();
            assert_eq!(
                search_locally(s, &query).await,
                vec![own(".hidden/h.md", 1, 1)],
                "{s:?}"
            );
            let mut regex = q(r"NEE+DLE\s", true, true, false);
            regex.root = root.clone();
            assert_eq!(
                search_locally(s, &regex).await,
                vec![own("src/a b:c.ts", 2, 1)],
                "{s:?}"
            );

            // Hostile patterns are searched for as text.
            let m = marker.display();
            for hostile in [
                format!("$(touch '{m}')"),
                format!("`touch {m}`"),
                format!("'; touch {m}; '"),
                format!("\"; touch {m}; \""),
            ] {
                std::fs::write(Path::new(&root).join("hostile.txt"), format!("{hostile}\n"))
                    .expect("write");
                let mut query = q(&hostile, false, true, false);
                query.root = root.clone();
                assert_eq!(
                    search_locally(s, &query).await,
                    vec![own("hostile.txt", 1, 1)],
                    "{s:?} {hostile}"
                );
            }
            // A line break in the pattern (the tool may refuse it; nothing else runs).
            let mut query = q(&format!("x\ntouch {m}"), true, true, false);
            query.root = root.clone();
            let proc = LocalSh::start(&script(&query.root, &search_argv(s, &query))).await;
            let _ = run(s, &query, 10, proc).await;
            assert!(!marker.exists(), "{s:?} ran user text");
        }
    }

    #[tokio::test]
    async fn generated_listings_run_on_a_real_shell() {
        if cfg!(windows) {
            return;
        }
        let tmp = tempfile::tempdir().expect("tmp");
        let root = project(tmp.path());
        let t = local_tools();
        let mut listers = Vec::new();
        if t.rg {
            listers.push(Lister::Rg);
        }
        if t.find {
            listers.push(Lister::Find);
        }
        // What the walk on this device finds.
        let (local, _) = crate::commands::search::walk_local_for_tests(&root);
        for l in listers {
            let proc = LocalSh::start(&script(&root, &list_argv(l))).await;
            let (mut files, truncated) =
                run_list(proc, l, 1000, LIST_TIMEOUT).await.expect("listed");
            files.sort();
            assert!(!truncated);
            assert_eq!(files, local, "{l:?}");
            assert!(files.contains(&"src/new\nline.txt".to_owned()));
            let proc = LocalSh::start(&script(&root, &list_argv(l))).await;
            let (files, truncated) = run_list(proc, l, 3, LIST_TIMEOUT).await.expect("listed");
            assert_eq!((files.len(), truncated), (3, true));
        }
    }
}
