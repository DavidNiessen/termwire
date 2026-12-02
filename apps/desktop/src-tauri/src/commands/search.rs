// SPDX-License-Identifier: GPL-3.0-or-later
//! Finding files and searching their contents for the editor ("Go to file", "Find in files").
//!
//! On this device the walk honours `.gitignore` / `.ignore` files (the `ignore` crate) and runs
//! on a blocking thread. On hosts (and terminal sessions) the server's own `rg`, or `find` and
//! GNU `grep`, do the work when they are there ([`search_remote`]); otherwise folders are listed
//! over SFTP. All skip version-control and dependency folders, stop at limits (entries walked,
//! files read, file size, results) and can be cancelled. Search results are streamed in
//! batches over a channel as they are found.

use crate::commands::files::{FilesState, FsSource};
use crate::commands::search_remote;
use crate::error::{CmdError, CmdResult};
use futures::StreamExt;
use globset::{Glob, GlobSet, GlobSetBuilder};
use parking_lot::Mutex;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use sftp_engine::{EntryKind, FileSystem, FsKind};
use specta::Type;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

/// Folders never walked (besides what `.gitignore` excludes).
pub(crate) const SKIP_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "bower_components",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".tox",
    ".gradle",
    ".idea",
    ".DS_Store",
];
/// Most files listed for "Go to file".
const MAX_FIND: usize = 50_000;
/// Most folders listed over SFTP by one walk.
const MAX_REMOTE_DIRS: usize = 5_000;
/// Most files read by one search.
const MAX_SEARCH_FILES: usize = 25_000;
/// Files larger than this are not searched (bytes), on this device and on hosts.
const MAX_LOCAL_FILE: u64 = 4 * 1024 * 1024;
pub(crate) const MAX_REMOTE_FILE: u64 = 1024 * 1024;
const DEFAULT_MAX_RESULTS: u32 = 2_000;
/// Characters of a matching line shown around the match.
const PREVIEW: usize = 220;

/// Running searches, by id (to cancel them).
#[derive(Default)]
pub struct SearchState {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// The search tools of the servers connected to.
    tools: search_remote::ToolCache,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundFiles {
    /// Paths relative to the root, with `/` separators, sorted.
    pub files: Vec<String>,
    /// Stopped at the limit: more files exist.
    pub truncated: bool,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub source: FsSource,
    pub root: String,
    pub pattern: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    /// Comma-separated globs a file must match (`*.ts, src/**`); empty: every file.
    pub include: String,
    /// Comma-separated globs of files and folders to leave out.
    pub exclude: String,
    pub max_results: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    /// Full path of the file.
    pub path: String,
    /// 1-based line and column (columns count UTF-16 code units, as the editor does).
    pub line: u32,
    pub column: u32,
    /// Length of the match in UTF-16 code units.
    pub length: u32,
    /// The line (or the part of a long line around the match).
    pub preview: String,
    /// Where the match starts in `preview` (UTF-16 code units).
    pub preview_start: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SearchEvent {
    Matches {
        matches: Vec<SearchMatch>,
    },
    #[serde(rename_all = "camelCase")]
    Done {
        files: u32,
        matches: u32,
        truncated: bool,
        cancelled: bool,
        error: Option<String>,
    },
}

/// Globs from a comma-separated list; a glob without `/` matches in any folder.
pub(crate) fn globs(list: &str) -> CmdResult<Option<GlobSet>> {
    let mut b = GlobSetBuilder::new();
    let mut any = false;
    for raw in list.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let p = raw.trim_start_matches("./").trim_end_matches('/');
        let pattern = if p.contains('/') || p.starts_with("**") {
            p.to_owned()
        } else {
            format!("**/{p}")
        };
        for pat in [pattern.clone(), format!("{pattern}/**")] {
            b.add(Glob::new(&pat).map_err(|e| CmdError::invalid(format!("{raw}: {e}")))?);
        }
        any = true;
    }
    if !any {
        return Ok(None);
    }
    b.build()
        .map(Some)
        .map_err(|e| CmdError::invalid(e.to_string()))
}

/// The regular expression searched for (the `regex` crate's syntax, which ripgrep shares).
pub(crate) fn regex_source(q: &SearchQuery) -> String {
    let base = if q.regex {
        q.pattern.clone()
    } else {
        regex::escape(&q.pattern)
    };
    if q.whole_word {
        format!(r"\b(?:{base})\b")
    } else {
        base
    }
}

pub(crate) fn matcher(q: &SearchQuery) -> CmdResult<Regex> {
    if q.pattern.is_empty() {
        return Err(CmdError::invalid("empty search"));
    }
    RegexBuilder::new(&regex_source(q))
        .case_insensitive(!q.case_sensitive)
        .multi_line(true)
        .size_limit(1 << 22)
        .build()
        .map_err(|e| CmdError::invalid(e.to_string()))
}

fn relative(root: &str, path: &str) -> String {
    let r = root.trim_end_matches(['/', '\\']);
    path.strip_prefix(r)
        .unwrap_or(path)
        .trim_start_matches(['/', '\\'])
        .replace('\\', "/")
}

fn utf16_len(s: &str) -> u32 {
    u32::try_from(s.encode_utf16().count()).unwrap_or(u32::MAX)
}

/// The matches of `re` in `text` (a file's content), at most `budget` of them.
fn find_in_text(re: &Regex, path: &str, text: &str, budget: usize) -> Vec<SearchMatch> {
    let mut out = Vec::new();
    for (i, line) in text.lines().enumerate() {
        if out.len() >= budget {
            break;
        }
        let number = u32::try_from(i + 1).unwrap_or(u32::MAX);
        find_in_line(re, path, number, line, budget, &mut out);
    }
    out
}

/// Adds the matches of `re` in line `number` of file `path` to `out`, until it holds `budget`.
pub(crate) fn find_in_line(
    re: &Regex,
    path: &str,
    number: u32,
    line: &str,
    budget: usize,
    out: &mut Vec<SearchMatch>,
) {
    if out.len() >= budget {
        return;
    }
    for m in re.find_iter(line) {
        if m.start() == m.end() {
            continue;
        }
        let before = &line[..m.start()];
        let (preview, preview_start) = if line.len() <= PREVIEW {
            (line.to_owned(), utf16_len(before))
        } else {
            let mut from = m.start().saturating_sub(PREVIEW / 3);
            while !line.is_char_boundary(from) {
                from -= 1;
            }
            let mut to = (m.end() + PREVIEW).min(line.len());
            while !line.is_char_boundary(to) {
                to += 1;
            }
            let prefix = if from > 0 { "…" } else { "" };
            (
                format!("{prefix}{}", &line[from..to]),
                utf16_len(prefix) + utf16_len(&line[from..m.start()]),
            )
        };
        out.push(SearchMatch {
            path: path.to_owned(),
            line: number,
            column: utf16_len(before) + 1,
            length: utf16_len(m.as_str()),
            preview,
            preview_start,
        });
        if out.len() >= budget {
            break;
        }
    }
}

/// The files the walk on this device finds under `root`, relative and sorted.
#[cfg(test)]
pub(crate) fn walk_local_for_tests(root: &str) -> (Vec<String>, bool) {
    let (files, truncated) = walk_local(root, usize::MAX, None, None, &AtomicBool::new(false));
    let mut rel: Vec<String> = files.iter().map(|f| relative(root, f)).collect();
    rel.sort();
    (rel, truncated)
}

/// Files under `root` on this device (honouring ignore files), at most `limit`.
fn walk_local(
    root: &str,
    limit: usize,
    include: Option<&GlobSet>,
    exclude: Option<&GlobSet>,
    cancel: &AtomicBool,
) -> (Vec<String>, bool) {
    let mut out = Vec::new();
    let root_owned = root.to_owned();
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .git_global(false)
        .require_git(false)
        .filter_entry(move |e| {
            let name = e.file_name().to_string_lossy();
            !(e.depth() > 0 && SKIP_DIRS.contains(&name.as_ref()))
        })
        .build();
    for entry in walker {
        if cancel.load(Ordering::Relaxed) {
            return (out, true);
        }
        let Ok(e) = entry else { continue };
        if !e.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let path = e.path().to_string_lossy().into_owned();
        let rel = relative(&root_owned, &path);
        if exclude.is_some_and(|g| g.is_match(&rel)) || include.is_some_and(|g| !g.is_match(&rel)) {
            continue;
        }
        out.push(path);
        if out.len() >= limit {
            return (out, true);
        }
    }
    (out, false)
}

/// Files under `root` on a host (breadth first over SFTP), at most `limit`.
async fn walk_remote(
    fs: &dyn FileSystem,
    root: &str,
    limit: usize,
    include: Option<&GlobSet>,
    exclude: Option<&GlobSet>,
    cancel: &AtomicBool,
) -> (Vec<(String, u64)>, bool) {
    let mut out = Vec::new();
    let mut queue = VecDeque::from([root.to_owned()]);
    let mut dirs = 0usize;
    while let Some(dir) = queue.pop_front() {
        if cancel.load(Ordering::Relaxed) || dirs >= MAX_REMOTE_DIRS {
            return (out, true);
        }
        dirs += 1;
        let Ok(entries) = fs.list(&dir).await else {
            continue;
        };
        for e in entries {
            let rel = relative(root, &e.path);
            if exclude.is_some_and(|g| g.is_match(&rel)) {
                continue;
            }
            match e.kind {
                EntryKind::Dir if !SKIP_DIRS.contains(&e.name.as_str()) => {
                    queue.push_back(e.path);
                }
                EntryKind::File => {
                    if include.is_some_and(|g| !g.is_match(&rel)) {
                        continue;
                    }
                    out.push((e.path, e.size));
                    if out.len() >= limit {
                        return (out, true);
                    }
                }
                _ => {}
            }
        }
    }
    (out, false)
}

fn register(state: &SearchState, id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    let mut running = state.running.lock();
    if let Some(old) = running.insert(id.to_owned(), flag.clone()) {
        old.store(true, Ordering::Relaxed);
    }
    flag
}

/// Lists the files under `root` (for "Go to file").
#[tauri::command]
#[specta::specta]
pub async fn fs_find(
    app: AppHandle,
    files: State<'_, FilesState>,
    search: State<'_, SearchState>,
    source: FsSource,
    root: String,
) -> CmdResult<FoundFiles> {
    let fs = files.fs(&app, &source).await?;
    if fs.kind() != FsKind::Local
        && let Some((mut files, truncated)) =
            search_remote::list(&app, &search.tools, &source, &root, MAX_FIND).await
    {
        files.sort_unstable();
        return Ok(FoundFiles { files, truncated });
    }
    let never = AtomicBool::new(false);
    let (paths, truncated) = if fs.kind() == FsKind::Local {
        let r = root.clone();
        tauri::async_runtime::spawn_blocking(move || {
            walk_local(&r, MAX_FIND, None, None, &AtomicBool::new(false))
        })
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
    } else {
        let (found, t) = walk_remote(&*fs, &root, MAX_FIND, None, None, &never).await;
        (found.into_iter().map(|(p, _)| p).collect(), t)
    };
    let mut files: Vec<String> = paths.iter().map(|p| relative(&root, p)).collect();
    files.sort_unstable();
    Ok(FoundFiles { files, truncated })
}

/// Searches the files under `query.root` for `query.pattern`, streaming matches to `channel`
/// until done, the result limit, or [`fs_search_cancel`] with the same `search_id`.
#[tauri::command]
#[specta::specta]
pub async fn fs_search(
    app: AppHandle,
    files: State<'_, FilesState>,
    search: State<'_, SearchState>,
    query: SearchQuery,
    search_id: String,
    channel: Channel<SearchEvent>,
) -> CmdResult<()> {
    let re = matcher(&query)?;
    let include = globs(&query.include)?;
    let exclude = globs(&query.exclude)?;
    let fs = files.fs(&app, &query.source).await?;
    let cancel = register(&search, &search_id);
    let max = query
        .max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, 20_000) as usize;
    let local = fs.kind() == FsKind::Local;
    if !local {
        let target = search_remote::Target {
            root: &query.root,
            re: &re,
            include: include.as_ref(),
            exclude: exclude.as_ref(),
            max,
        };
        let emit = |matches| channel.send(SearchEvent::Matches { matches }).is_ok();
        let done = search_remote::search(&app, &search.tools, &query, &target, &cancel, emit).await;
        if let Some(done) = done {
            search.running.lock().remove(&search_id);
            let _ = channel.send(SearchEvent::Done {
                files: done.files,
                matches: u32::try_from(done.matches).unwrap_or(u32::MAX),
                truncated: done.truncated,
                cancelled: done.cancelled,
                error: None,
            });
            return Ok(());
        }
    }
    let (paths, mut truncated): (Vec<(String, u64)>, bool) = if local {
        let r = query.root.clone();
        let c = cancel.clone();
        let (inc, exc) = (include.clone(), exclude.clone());
        let (p, t) = tauri::async_runtime::spawn_blocking(move || {
            walk_local(&r, MAX_SEARCH_FILES, inc.as_ref(), exc.as_ref(), &c)
        })
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?;
        (p.into_iter().map(|x| (x, 0)).collect(), t)
    } else {
        walk_remote(
            &*fs,
            &query.root,
            MAX_SEARCH_FILES,
            include.as_ref(),
            exclude.as_ref(),
            &cancel,
        )
        .await
    };
    let limit = if local {
        MAX_LOCAL_FILE
    } else {
        MAX_REMOTE_FILE
    };
    let found = Arc::new(Mutex::new(0usize));
    let scanned = Arc::new(Mutex::new(0u32));
    let parallel = if local { 16 } else { 4 };
    let mut results = futures::stream::iter(paths.into_iter().map(|(path, size)| {
        let fs = fs.clone();
        let re = re.clone();
        let cancel = cancel.clone();
        let found = found.clone();
        let scanned = scanned.clone();
        async move {
            if cancel.load(Ordering::Relaxed) || *found.lock() >= max || size > limit {
                return Vec::new();
            }
            let Ok(content) = sftp_engine::read_file(&*fs, &path, limit).await else {
                return Vec::new();
            };
            *scanned.lock() += 1;
            let Some((text, _)) = sftp_engine::text::decode(&content.bytes) else {
                return Vec::new();
            };
            let budget = max.saturating_sub(*found.lock());
            let m = find_in_text(&re, &path, &text, budget);
            *found.lock() += m.len();
            m
        }
    }))
    .buffer_unordered(parallel);
    let mut total = 0usize;
    while let Some(batch) = results.next().await {
        if batch.is_empty() {
            continue;
        }
        total += batch.len();
        if channel
            .send(SearchEvent::Matches { matches: batch })
            .is_err()
        {
            cancel.store(true, Ordering::Relaxed);
            break;
        }
        if total >= max {
            truncated = true;
            cancel.store(true, Ordering::Relaxed);
        }
    }
    drop(results);
    let cancelled = cancel.load(Ordering::Relaxed) && total < max;
    search.running.lock().remove(&search_id);
    let files_read = *scanned.lock();
    let _ = channel.send(SearchEvent::Done {
        files: files_read,
        matches: u32::try_from(total).unwrap_or(u32::MAX),
        truncated,
        cancelled,
        error: None,
    });
    Ok(())
}

/// Stops search `search_id`.
#[tauri::command]
#[specta::specta]
pub fn fs_search_cancel(search: State<'_, SearchState>, search_id: String) {
    if let Some(flag) = search.running.lock().remove(&search_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(pattern: &str, regex: bool, case: bool, word: bool) -> SearchQuery {
        SearchQuery {
            source: FsSource::Local,
            root: String::new(),
            pattern: pattern.into(),
            regex,
            case_sensitive: case,
            whole_word: word,
            include: String::new(),
            exclude: String::new(),
            max_results: None,
        }
    }

    #[test]
    fn finds_matches_with_utf16_columns() {
        let re = matcher(&q("wörld", false, false, false)).expect("re");
        let m = find_in_text(&re, "/a", "héllo\nsay hé WÖRLD!\n", 10);
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].line, m[0].column, m[0].length), (2, 8, 5));
        assert_eq!(m[0].preview_start, 7);
        let emoji = matcher(&q("x", false, true, false)).expect("re");
        let m = find_in_text(&emoji, "/a", "😀x", 10);
        assert_eq!(m[0].column, 3, "the emoji is two UTF-16 units");
    }

    #[test]
    fn honours_case_words_and_regexes() {
        let text = "Foo foo food\n";
        let count =
            |query: SearchQuery| find_in_text(&matcher(&query).expect("re"), "/a", text, 99).len();
        assert_eq!(count(q("foo", false, false, false)), 3);
        assert_eq!(count(q("foo", false, true, false)), 2);
        assert_eq!(count(q("foo", false, false, true)), 2);
        assert_eq!(count(q("fo+d?", true, true, false)), 2);
        assert_eq!(
            count(q("a.c", false, true, false)),
            0,
            "plain text is not a regex"
        );
        assert!(matcher(&q("(", true, true, false)).is_err());
        assert!(matcher(&q("", false, true, false)).is_err());
        assert_eq!(
            find_in_text(
                &matcher(&q("o", false, true, false)).expect("re"),
                "/a",
                text,
                2
            )
            .len(),
            2
        );
    }

    #[test]
    fn trims_long_lines_around_the_match() {
        let line = format!("{}needle{}", "a".repeat(500), "b".repeat(500));
        let m = find_in_text(
            &matcher(&q("needle", false, true, false)).expect("re"),
            "/a",
            &line,
            1,
        );
        let p = &m[0];
        assert!(p.preview.starts_with('…'));
        let start = p.preview_start as usize;
        let chars: Vec<u16> = p.preview.encode_utf16().collect();
        assert_eq!(String::from_utf16_lossy(&chars[start..start + 6]), "needle");
    }

    #[test]
    fn globs_match_names_and_folders() {
        let g = globs("*.ts, docs/").expect("globs").expect("some");
        assert!(g.is_match("src/a.ts"));
        assert!(g.is_match("a.ts"));
        assert!(g.is_match("docs/guide/x.md"));
        assert!(!g.is_match("src/a.rs"));
        assert!(globs(" , ").expect("globs").is_none());
        assert!(globs("[").is_err());
    }

    #[test]
    fn walks_locally_honouring_ignore_files() {
        let d = tempfile::tempdir().expect("tmp");
        let root = d.path();
        std::fs::create_dir_all(root.join("src")).expect("mkdir");
        std::fs::create_dir_all(root.join("node_modules/x")).expect("mkdir");
        std::fs::create_dir_all(root.join("build")).expect("mkdir");
        std::fs::write(root.join(".gitignore"), "build/\n").expect("w");
        std::fs::write(root.join("src/a.ts"), "a").expect("w");
        std::fs::write(root.join(".env"), "A=1").expect("w");
        std::fs::write(root.join("node_modules/x/i.js"), "x").expect("w");
        std::fs::write(root.join("build/out.js"), "x").expect("w");
        let r = root.to_string_lossy().into_owned();
        let (files, truncated) = walk_local(&r, 100, None, None, &AtomicBool::new(false));
        let mut rel: Vec<String> = files.iter().map(|f| relative(&r, f)).collect();
        rel.sort();
        assert_eq!(rel, vec![".env", ".gitignore", "src/a.ts"]);
        assert!(!truncated);
        let (one, truncated) = walk_local(&r, 1, None, None, &AtomicBool::new(false));
        assert_eq!(one.len(), 1);
        assert!(truncated);
    }
}
