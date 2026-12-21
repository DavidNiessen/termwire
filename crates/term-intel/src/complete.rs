// SPDX-License-Identifier: GPL-3.0-or-later
//! Deterministic autocomplete.
//!
//! [`Completer::complete`] takes the current command line and cursor and returns ranked
//! [`Suggestion`]s from four sources:
//!
//! 1. **History**: prefix, then fuzzy matches of the current simple command, ranked by
//!    frecency ([`HistoryIndex`]), after every other source. Accepting one replaces the whole
//!    simple command.
//! 2. **Snippets**: by label (prefix / fuzzy) or script content.
//! 3. **Command specs** ([`SpecSet`]): command names, subcommands, options and fixed values
//!    for the word under the cursor, following wrappers such as `sudo`.
//! 4. **Paths**: when a path is expected, the completer asks a [`PathProvider`] for the
//!    directory listing. Remote listing is asynchronous (SFTP), so the provider may answer
//!    "not available yet"; the result then carries [`Completion::needs_paths`], and the app
//!    calls [`Completer::complete_with_entries`] once it has the entries.
//!
//! For other dynamic argument kinds (branches, services, processes, …) the result names the
//! [`Completion::expected`] kind; the app can fetch candidates and merge them with
//! [`Completion::add_values`].
//!
//! Scores are fixed bands (paths 900, values 870, subcommands 860, options 840, commands 800
//! or 860 for a command name typed in full, snippets 300–700, history 100–290), so ordering
//! is stable and explainable. Command names that start with the word rank by how often the
//! history ran them; names that only contain its letters come after all of those, and are
//! left out when enough names start with it. Ties are broken by label. History comes last: it is offered
//! when nothing else fits, and otherwise at the end of the list (its best match is kept there
//! even when the list is full, for the inline suggestion).

use crate::history::{HistoryIndex, fuzzy_quality};
use crate::spec::{ArgKind, CommandSpec, OptionSpec, SpecSet};
use crate::tokenize::{CommandContext, Dialect, command_context_with};
use core_model::{Snippet, SnippetId};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::ops::Range;
use std::sync::Arc;

/// Default maximum number of suggestions.
pub const DEFAULT_LIMIT: usize = 20;
/// Maximum number of snippets considered.
const MAX_SNIPPETS: usize = 10_000;
/// Maximum number of directory entries considered per listing.
const MAX_ENTRIES: usize = 20_000;

const SCORE_PATH: f64 = 900.0;
const SCORE_VALUE: f64 = 870.0;
const SCORE_SUBCOMMAND: f64 = 860.0;
const SCORE_OPTION: f64 = 840.0;
const SCORE_COMMAND: f64 = 800.0;
/// Spec'd commands that exist on one operating system only (macOS tools, Windows package
/// managers): left out entirely, rather than ranked lower, where they are known to be missing.
const ONE_OS_ONLY: &[&str] = &[
    "caffeinate",
    "choco",
    "codesign",
    "defaults",
    "diskutil",
    "ditto",
    "hdiutil",
    "launchctl",
    "mas",
    "mdfind",
    "mdls",
    "mdutil",
    "networksetup",
    "osascript",
    "pbcopy",
    "pbpaste",
    "plutil",
    "pmset",
    "port",
    "say",
    "scoop",
    "scutil",
    "security",
    "softwareupdate",
    "spctl",
    "sw_vers",
    "tccutil",
    "winget",
    "xcode-select",
    "xcodebuild",
    "xcrun",
];

/// Bonus for a command name typed in full: it ranks first (above every history match) so the
/// list still names it and shows what it does.
const EXACT_BONUS: f64 = 60.0;
/// How far a command name that only matches fuzzily (`dotlockfile` for `dock`) is moved down,
/// below every name that starts with what was typed (also one known to be missing).
const FUZZY_COMMAND_PENALTY: f64 = 60.0;
/// Command names starting with what was typed from which on fuzzy ones are left out.
const ENOUGH_PREFIX_MATCHES: usize = 3;

/// Where a suggestion comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SuggestionKind {
    Path,
    Value,
    Subcommand,
    Option,
    Command,
    Snippet,
    History,
}

/// One completion candidate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    /// Text that replaces [`Self::replace`] in the input line (already shell-quoted).
    pub text: String,
    /// Byte range of the input line to replace.
    pub replace: Range<usize>,
    /// What to show in the list.
    pub label: String,
    pub description: Option<String>,
    pub kind: SuggestionKind,
    /// Higher is better; see the [module docs](self) for the bands.
    pub score: f64,
    /// For snippet suggestions, the snippet to run (the app may fill in variables).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippet_id: Option<SnippetId>,
}

/// An entry of a directory listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathEntry {
    /// File name without directory.
    pub name: String,
    pub is_dir: bool,
}

/// A directory listing the completer needs but could not get synchronously.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeedsPaths {
    /// Directory as typed (unquoted): `""` is the working directory, otherwise it ends with
    /// `/` and may start with `~` or be relative. The app resolves it on the remote host.
    pub dir: String,
    /// Only directories are useful here (e.g. `cd`).
    pub directories_only: bool,
}

/// Supplies directory listings, e.g. from an SFTP cache.
pub trait PathProvider {
    /// Lists `dir` (see [`NeedsPaths::dir`]). Return `None` if the listing is not available
    /// right now; the completion result then asks for it.
    fn list_dir(&mut self, dir: &str) -> Option<Vec<PathEntry>>;
}

/// A provider that never has listings.
#[derive(Debug, Clone, Copy, Default)]
pub struct NoPaths;

impl PathProvider for NoPaths {
    fn list_dir(&mut self, _dir: &str) -> Option<Vec<PathEntry>> {
        None
    }
}

struct FixedEntries<'a> {
    dir: &'a str,
    entries: &'a [PathEntry],
}

impl PathProvider for FixedEntries<'_> {
    fn list_dir(&mut self, dir: &str) -> Option<Vec<PathEntry>> {
        (dir == self.dir).then(|| self.entries.to_vec())
    }
}

/// The result of a completion request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    /// Ranked suggestions, best first.
    pub suggestions: Vec<Suggestion>,
    /// Byte range of the word being completed.
    pub replace: Range<usize>,
    /// The unquoted part of the word before the cursor.
    pub current: String,
    /// Argument kind expected at the cursor, for app-side dynamic generators.
    pub expected: Option<ArgKind>,
    /// Set when path suggestions are missing because the listing was not available.
    pub needs_paths: Option<NeedsPaths>,
    /// Canonical names of the command and subcommands the cursor is in (after wrappers such
    /// as `sudo`), e.g. `["git", "checkout"]`. The first entry may be a command without a
    /// spec. Lets the app pick a generator for [`Self::expected`].
    #[serde(default)]
    pub command_path: Vec<String>,
    #[serde(skip)]
    open_quote: Option<char>,
    #[serde(skip)]
    dialect: Dialect,
    #[serde(skip)]
    limit: usize,
}

impl Completion {
    /// Ranks app-provided candidates for [`Self::expected`] (e.g. branch names) against the
    /// current word and merges them into [`Self::suggestions`].
    pub fn add_values<S: AsRef<str>>(&mut self, values: impl IntoIterator<Item = S>) {
        let kind_desc = self.expected.map(|k| format!("{k:?}").to_lowercase());
        for v in values.into_iter().take(MAX_ENTRIES) {
            let v = v.as_ref();
            if has_control(v) {
                continue;
            }
            if let Some(bonus) = prefix_bonus(&self.current, v) {
                self.suggestions.push(Suggestion {
                    text: quote_word(self.dialect, self.open_quote, v, false),
                    replace: self.replace.clone(),
                    label: v.to_owned(),
                    description: kind_desc.clone(),
                    kind: SuggestionKind::Value,
                    score: SCORE_VALUE + bonus,
                    snippet_id: None,
                });
            }
        }
        finalize(&mut self.suggestions, self.limit);
    }

    /// Like [`Self::add_values`], with a description per value. Fuzzy matches are kept too,
    /// ranked below prefix matches.
    pub fn add_described<S: AsRef<str>, D: AsRef<str>>(
        &mut self,
        values: impl IntoIterator<Item = (S, Option<D>)>,
    ) {
        for (v, d) in values.into_iter().take(MAX_ENTRIES) {
            let v = v.as_ref();
            if v == self.current || has_control(v) {
                continue;
            }
            if let Some(bonus) = match_bonus(&self.current, v) {
                self.suggestions.push(Suggestion {
                    text: quote_word(self.dialect, self.open_quote, v, false),
                    replace: self.replace.clone(),
                    label: v.to_owned(),
                    description: d.map(|d| d.as_ref().to_owned()),
                    kind: SuggestionKind::Value,
                    score: SCORE_VALUE + bonus,
                    snippet_id: None,
                });
            }
        }
        finalize(&mut self.suggestions, self.limit);
    }
}

/// A command that exists on the machine the shell runs on (an executable on `PATH`, a
/// builtin, an alias or a function).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownCommand {
    pub name: String,
    /// E.g. "executable in /usr/bin", "shell builtin", or what an alias expands to.
    pub description: Option<String>,
}

/// The commands found on a machine, prepared for [`Completer::set_command_set`]: sorted by
/// name, without duplicates or names the engine cannot offer. Building it sorts the whole
/// listing, so it is built once per listing and shared (behind an [`Arc`]) by every
/// completer that uses it.
#[derive(Debug, Clone, Default)]
pub struct KnownCommandSet {
    list: Vec<KnownCommand>,
    /// The names in lower case, as Windows shells compare them.
    keys: std::collections::HashSet<String>,
}

impl KnownCommandSet {
    #[must_use]
    pub fn new(commands: impl IntoIterator<Item = KnownCommand>) -> Self {
        let mut list: Vec<KnownCommand> = commands
            .into_iter()
            .filter(|c| {
                !c.name.is_empty() && !c.name.contains('/') && !has_space_or_control(&c.name)
            })
            .take(MAX_ENTRIES)
            .collect();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list.dedup_by(|a, b| a.name == b.name);
        let keys = list.iter().map(|c| c.name.to_ascii_lowercase()).collect();
        Self { list, keys }
    }

    /// The commands, sorted by name.
    #[must_use]
    pub fn commands(&self) -> &[KnownCommand] {
        &self.list
    }
}

#[derive(Debug, Clone)]
struct SnippetEntry {
    id: SnippetId,
    label: String,
    label_lower: String,
    script: String,
    script_lower: String,
}

/// The completion engine. See the [module docs](self).
#[derive(Debug, Clone)]
pub struct Completer {
    specs: Cow<'static, SpecSet>,
    // Shared, so that a clone (one per request) copies none of them; changed copy-on-write.
    history: Arc<HistoryIndex>,
    snippets: Arc<Vec<SnippetEntry>>,
    /// Commands found on the machine.
    commands: Arc<KnownCommandSet>,
    /// Environment variables for `$NAME` completion.
    env: Vec<crate::generators::Value>,
    /// Quoting rules and conventions of the shell.
    dialect: Dialect,
    limit: usize,
}

impl Default for Completer {
    fn default() -> Self {
        Self::new()
    }
}

impl Completer {
    /// A completer with the built-in specs and empty history.
    #[must_use]
    pub fn new() -> Self {
        Self {
            specs: Cow::Borrowed(SpecSet::builtin()),
            history: Arc::new(HistoryIndex::new()),
            snippets: Arc::new(Vec::new()),
            commands: Arc::new(KnownCommandSet::default()),
            env: crate::generators::env_values(std::iter::empty()),
            dialect: Dialect::Posix,
            limit: DEFAULT_LIMIT,
        }
    }

    /// Sets the shell the line is typed into. PowerShell and cmd read backslashes as
    /// directory separators, match command names without regard to case and use their own
    /// built-in specs (e.g. `ls` is `Get-ChildItem` in PowerShell), unless specs were set
    /// with [`Self::with_specs`].
    pub fn set_dialect(&mut self, dialect: Dialect) {
        self.dialect = dialect;
        if let Cow::Borrowed(_) = self.specs {
            self.specs = Cow::Borrowed(SpecSet::for_dialect(dialect));
        }
    }

    /// The shell set with [`Self::set_dialect`].
    #[must_use]
    pub const fn dialect(&self) -> Dialect {
        self.dialect
    }

    /// Replaces the command specs.
    #[must_use]
    pub fn with_specs(mut self, specs: SpecSet) -> Self {
        self.specs = Cow::Owned(specs);
        self
    }

    /// The command specs in use.
    #[must_use]
    pub fn specs(&self) -> &SpecSet {
        &self.specs
    }

    /// The history index.
    #[must_use]
    pub fn history(&self) -> &HistoryIndex {
        &self.history
    }

    /// Mutable access to the history index (to record executed commands).
    pub fn history_mut(&mut self) -> &mut HistoryIndex {
        Arc::make_mut(&mut self.history)
    }

    /// Replaces the history index.
    pub fn set_history(&mut self, history: HistoryIndex) {
        self.history = Arc::new(history);
    }

    /// Replaces the snippets offered as suggestions.
    pub fn set_snippets(&mut self, snippets: &[Snippet]) {
        let entries = snippets
            .iter()
            .take(MAX_SNIPPETS)
            .map(|s| SnippetEntry {
                id: s.id,
                label: s.label.clone(),
                label_lower: s.label.to_lowercase(),
                script: s.script.clone(),
                script_lower: s.script.to_lowercase(),
            })
            .collect();
        self.snippets = Arc::new(entries);
    }

    /// Sets the commands that exist on the machine (from `PATH`, builtins, aliases), offered
    /// at the command position next to the commands with a spec.
    pub fn set_commands(&mut self, commands: impl IntoIterator<Item = KnownCommand>) {
        self.set_command_set(Arc::new(KnownCommandSet::new(commands)));
    }

    /// [`Self::set_commands`] with a set built beforehand (and shared).
    pub fn set_command_set(&mut self, commands: Arc<KnownCommandSet>) {
        self.commands = commands;
    }

    /// The commands set with [`Self::set_commands`].
    #[must_use]
    pub fn commands(&self) -> &[KnownCommand] {
        self.commands.commands()
    }

    /// The commands the history starts with (aliases and functions included), leaving out
    /// those of other shells (see the history suggestions).
    #[must_use]
    pub fn history_commands(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .history
            .items()
            .iter()
            .filter_map(|item| {
                item.command
                    .split_whitespace()
                    .find(|w| self.dialect.is_windows() || !is_assignment(w))
            })
            .filter(|w| !self.foreign(w))
            .map(str::to_owned)
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// Sets the environment variables offered after `$` (name, value). Common variables are
    /// always included.
    pub fn set_environment<'a>(
        &mut self,
        vars: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
    ) {
        self.env = crate::generators::env_values(vars);
    }

    /// Sets the maximum number of suggestions (at least 1).
    pub fn set_limit(&mut self, limit: usize) {
        self.limit = limit.max(1);
    }

    /// Completes `line` at byte offset `cursor`, at unix time `now` (seconds, for frecency).
    /// Path suggestions are never available synchronously; see [`Completion::needs_paths`].
    #[must_use]
    pub fn complete(&self, line: &str, cursor: usize, now: i64) -> Completion {
        self.complete_with(line, cursor, now, &mut NoPaths)
    }

    /// Like [`Self::complete`], with directory listings from `paths`.
    pub fn complete_with(
        &self,
        line: &str,
        cursor: usize,
        now: i64,
        paths: &mut dyn PathProvider,
    ) -> Completion {
        let ctx = command_context_with(line, cursor, self.dialect);
        let cursor = ctx.replace.end;
        let mut out = Completion {
            suggestions: Vec::new(),
            replace: ctx.replace.clone(),
            current: ctx.current.clone(),
            expected: None,
            needs_paths: None,
            command_path: Vec::new(),
            open_quote: ctx.open_quote,
            dialect: self.dialect,
            limit: self.limit,
        };
        let segment = &line[ctx.command_start.min(cursor)..cursor];
        self.history_suggestions(
            segment,
            ctx.command_start..cursor,
            line.is_empty(),
            now,
            &mut out,
        );
        self.snippet_suggestions(segment, ctx.command_start..cursor, &mut out);
        self.spec_suggestions(line, &ctx, paths, &mut out);
        // `cd` to a relative path from another directory: not where it leads from here.
        let windows = self.dialect.is_windows();
        out.suggestions.retain(|s| {
            s.kind != SuggestionKind::History || !missing_directory(&s.text, windows, paths)
        });
        finalize(&mut out.suggestions, self.limit);
        out
    }

    /// Completes again after the app fetched the listing requested by
    /// [`Completion::needs_paths`].
    #[must_use]
    pub fn complete_with_entries(
        &self,
        line: &str,
        cursor: usize,
        now: i64,
        dir: &str,
        entries: &[PathEntry],
    ) -> Completion {
        self.complete_with(line, cursor, now, &mut FixedEntries { dir, entries })
    }

    fn history_suggestions(
        &self,
        segment: &str,
        replace: Range<usize>,
        empty_line: bool,
        now: i64,
        out: &mut Completion,
    ) {
        if segment.trim().is_empty() && !empty_line {
            return;
        }
        let band = |s: f64, base: f64, width: f64| base + width * s / (s + 2.0);
        let mut push = |cmd: &str, score: f64| {
            out.suggestions.push(Suggestion {
                text: cmd.to_owned(),
                replace: replace.clone(),
                label: cmd.to_owned(),
                description: None,
                kind: SuggestionKind::History,
                score,
                snippet_id: None,
            });
        };
        let prefix = if segment.is_empty() {
            Vec::new()
        } else {
            self.history.prefix_matches(segment, now, self.limit)
        };
        let foreign = |cmd: &str| {
            let word = cmd
                .split_whitespace()
                .find(|w| self.dialect.is_windows() || !is_assignment(w))
                .unwrap_or_default();
            self.foreign(word)
        };
        let found = prefix.len();
        for (item, s) in prefix {
            if !foreign(&item.command) {
                push(&item.command, band(s, 200.0, 90.0));
            }
        }
        if found < self.limit && (segment.len() >= 2 || segment.is_empty()) {
            for (item, s) in self.history.fuzzy_matches(segment, now, self.limit) {
                if foreign(&item.command) {
                    continue;
                }
                if item.command != segment && !item.command.starts_with(segment) {
                    push(&item.command, band(s, 100.0, 90.0));
                } else if segment.is_empty() {
                    push(&item.command, band(s, 200.0, 90.0));
                }
            }
        }
    }

    fn snippet_suggestions(&self, segment: &str, replace: Range<usize>, out: &mut Completion) {
        let query = segment.trim();
        if query.is_empty() || self.snippets.is_empty() {
            return;
        }
        let q = query.to_lowercase();
        let q_ascii = query.to_ascii_lowercase();
        for s in self.snippets.iter() {
            let score = if s.label_lower.starts_with(&q) {
                Some(700.0 - (s.label.len() as f64).min(99.0))
            } else if let Some(quality) = fuzzy_quality(q_ascii.as_bytes(), s.label.as_bytes()) {
                Some(450.0 + 100.0 * quality)
            } else if q.len() >= 2 && s.script_lower.contains(&q) {
                Some(300.0)
            } else {
                None
            };
            if let Some(score) = score {
                out.suggestions.push(Suggestion {
                    text: s.script.clone(),
                    replace: replace.clone(),
                    label: s.label.clone(),
                    description: s.script.lines().next().map(str::to_owned),
                    kind: SuggestionKind::Snippet,
                    score,
                    snippet_id: Some(s.id),
                });
            }
        }
    }

    fn spec_suggestions(
        &self,
        line: &str,
        ctx: &CommandContext,
        paths: &mut dyn PathProvider,
        out: &mut Completion,
    ) {
        let cur = ctx.current.as_str();
        if self.env_suggestions(line, ctx, out) {
            return;
        }
        if ctx.after_redirect {
            out.expected = Some(ArgKind::Path);
            path_suggestions(ctx, false, paths, out);
            return;
        }
        match resolve(&self.specs, &ctx.words, ctx.dialect) {
            Position::CommandName => {
                if cur.contains('/') || (ctx.dialect.is_windows() && cur.contains('\\')) {
                    out.expected = Some(ArgKind::Path);
                    path_suggestions(ctx, false, paths, out);
                } else {
                    out.expected = Some(ArgKind::Command);
                    self.command_names(ctx, out);
                }
            }
            Position::Unknown(name) => {
                out.command_path = vec![name];
                out.expected = Some(ArgKind::Path);
                path_suggestions(ctx, false, paths, out);
            }
            Position::InSpec(r) => {
                out.command_path = r.chain.iter().map(|c| c.name().to_owned()).collect();
                self.in_spec(line, ctx, &r, paths, out);
            }
        }
    }

    fn command_names(&self, ctx: &CommandContext, out: &mut Completion) {
        let cur = ctx.current.as_str();
        if cur.is_empty() {
            return; // History covers the empty command position.
        }
        // Windows shells ignore case: `PWD` runs `pwd`.
        let exact = |name: &str| {
            name == cur || (ctx.dialect.is_windows() && name.eq_ignore_ascii_case(cur))
        };
        let used = self.command_usage(cur);
        // The bonus of `name`, and whether it starts with what was typed. A name that only
        // contains its letters in order (`dotlockfile` for `dock`) ranks below every name that
        // starts with them, also one known to be missing on the machine.
        let bonus = |name: &str| -> Option<(f64, bool)> {
            if exact(name) {
                return Some((EXACT_BONUS, true));
            }
            if let Some(b) = prefix_bonus(cur, name) {
                return Some((b + usage_bonus(used.get(name).copied().unwrap_or(0)), true));
            }
            match_bonus(cur, name).map(|b| (b - FUZZY_COMMAND_PENALTY, false))
        };
        let mut found: Vec<(Suggestion, bool)> = Vec::new();
        let mut named: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for (name, spec) in self.specs.names() {
            named.insert(name);
            let on_machine = self.on_machine(name);
            // PowerShell and cmd sets are built on the POSIX specs: those commands exist on
            // Windows only once installed (git, ssh, curl), so they need to be found first.
            if ctx.dialect.is_windows()
                && !SpecSet::native_to(ctx.dialect, name)
                && on_machine != Some(true)
            {
                continue;
            }
            if on_machine == Some(false) && ONE_OS_ONLY.contains(&name) {
                continue;
            }
            if let Some((bonus, prefix)) = bonus(name) {
                // A spec'd command that is known to be missing on this machine ranks lower.
                let missing = on_machine == Some(false);
                found.push((
                    Suggestion {
                        text: quote_word(ctx.dialect, ctx.open_quote, name, false),
                        replace: ctx.replace.clone(),
                        label: name.to_owned(),
                        description: Some(command_description(name, spec)),
                        kind: SuggestionKind::Command,
                        score: SCORE_COMMAND + bonus - if missing { 60.0 } else { 0.0 },
                        snippet_id: None,
                    },
                    prefix,
                ));
            }
        }
        let builtins = crate::generators::shell_builtins(ctx.dialect)
            .iter()
            .filter(|(n, _)| !self.has_command(n))
            .map(|(n, d)| ((*n).to_owned(), Some(format!("shell builtin · {d}"))));
        let machine = self
            .commands
            .list
            .iter()
            .map(|c| (c.name.clone(), c.description.clone()));
        for (name, description) in machine.chain(builtins) {
            if named.contains(name.as_str())
                || (ctx.dialect.is_windows() && named.iter().any(|n| n.eq_ignore_ascii_case(&name)))
            {
                continue;
            }
            if let Some((bonus, prefix)) = bonus(&name) {
                found.push((
                    Suggestion {
                        text: quote_word(ctx.dialect, ctx.open_quote, &name, false),
                        replace: ctx.replace.clone(),
                        label: name,
                        description,
                        kind: SuggestionKind::Command,
                        // Below spec'd commands, which come with subcommands and options.
                        score: SCORE_COMMAND - 1.0 + bonus,
                        snippet_id: None,
                    },
                    prefix,
                ));
            }
        }
        // With enough names that start with what was typed, the fuzzy ones are only noise.
        let keep_fuzzy = found.iter().filter(|(_, p)| *p).count() < ENOUGH_PREFIX_MATCHES;
        out.suggestions.extend(
            found
                .into_iter()
                .filter(|(_, prefix)| *prefix || keep_fuzzy)
                .map(|(s, _)| s),
        );
    }

    /// How often the history ran each command starting with `prefix` (by its first word).
    fn command_usage(&self, prefix: &str) -> std::collections::HashMap<&str, u32> {
        let mut used = std::collections::HashMap::new();
        for item in self.history.items() {
            if !item.command.starts_with(prefix) {
                continue;
            }
            if let Some(word) = item.command.split_whitespace().next() {
                let n = used.entry(word).or_insert(0u32);
                *n = n.saturating_add(item.count);
            }
        }
        used
    }

    /// Whether a command of the machine is called `name` (compared as the shell does).
    fn has_command(&self, name: &str) -> bool {
        if self.dialect.is_windows() {
            self.commands.keys.contains(&name.to_ascii_lowercase())
        } else {
            self.commands
                .list
                .binary_search_by(|c| c.name.as_str().cmp(name))
                .is_ok()
        }
    }

    /// Whether `name` exists in this shell on this machine: a shell builtin or a command found
    /// on it. `None` when the machine's commands are not known.
    fn on_machine(&self, name: &str) -> Option<bool> {
        let builtin = crate::generators::shell_builtins(self.dialect)
            .iter()
            .any(|(n, _)| {
                *n == name || (self.dialect.is_windows() && n.eq_ignore_ascii_case(name))
            });
        // The integration's own commands are there wherever it is.
        if builtin || crate::generators::INTEGRATION_COMMANDS.contains(&name) {
            return Some(true);
        }
        if self.commands.list.is_empty() {
            return None;
        }
        Some(self.has_command(name))
    }

    /// Whether a history entry starting with `word` belongs to another shell: its command is
    /// one every user of that shell knows (`pwd` and `ls` from bash, `Get-ChildItem` from
    /// PowerShell, `dir` from cmd, …) and it does not exist here. Local terminals share their
    /// history, so a cmd tab would otherwise offer what was typed in PowerShell or WSL.
    /// Commands nobody knows (the user's own aliases and functions) are kept.
    fn foreign(&self, word: &str) -> bool {
        if word.is_empty() || word.contains(['/', '\\', '$', '%', '.']) {
            return false;
        }
        if self.on_machine(word) != Some(false) {
            return false;
        }
        let in_list =
            |list: &[(&str, &str)]| list.iter().any(|(n, _)| n.eq_ignore_ascii_case(word));
        let windows = in_list(crate::generators::CMD_BUILTINS)
            || in_list(crate::generators::POWERSHELL_BUILTINS)
            || SpecSet::native_to(Dialect::Cmd, word)
            || SpecSet::native_to(Dialect::PowerShell, word);
        if !self.dialect.is_windows() {
            // A POSIX tool may live outside the directories searched (nvm, conda): only what
            // exists in Windows shells alone is taken for foreign.
            return windows
                && !in_list(crate::generators::BUILTINS)
                && SpecSet::builtin().get(word).is_none();
        }
        windows || in_list(crate::generators::BUILTINS) || SpecSet::builtin().get(word).is_some()
    }

    /// `$NAME` / `${NAME` at the cursor: suggests environment variables. Returns whether the
    /// word is a variable reference (then nothing else is suggested).
    fn env_suggestions(&self, line: &str, ctx: &CommandContext, out: &mut Completion) -> bool {
        if ctx.open_quote == Some('\'') {
            return false;
        }
        let Some(raw) = line.get(ctx.replace.clone()) else {
            return false;
        };
        match ctx.dialect {
            Dialect::Posix => {}
            Dialect::PowerShell => return self.ps_env_suggestions(raw, ctx, out),
            Dialect::Cmd => return self.cmd_env_suggestions(raw, ctx, out),
        }
        let Some(dollar) = raw.rfind('$') else {
            return false;
        };
        let after = &raw[dollar + 1..];
        let (brace, name) = match after.strip_prefix('{') {
            Some(n) => (true, n),
            None => (false, after),
        };
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return false;
        }
        let start = ctx.replace.start + dollar + 1 + usize::from(brace);
        let replace = start..ctx.replace.end;
        for v in &self.env {
            if v.value == name {
                continue;
            }
            // Special parameters ($?, $$, $!) only make sense right after `$`.
            let special = !v
                .value
                .starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
            if special && (brace || !name.is_empty()) {
                continue;
            }
            let Some(bonus) = match_bonus(name, &v.value) else {
                continue;
            };
            let text = if brace {
                format!("{}}}", v.value)
            } else {
                v.value.clone()
            };
            out.suggestions.push(Suggestion {
                text,
                replace: replace.clone(),
                label: format!("${}", v.value),
                description: v.description.clone(),
                kind: SuggestionKind::Value,
                score: SCORE_VALUE + bonus,
                snippet_id: None,
            });
        }
        out.replace = replace;
        name.clone_into(&mut out.current);
        true
    }

    /// PowerShell: `$env:NAME`.
    fn ps_env_suggestions(&self, raw: &str, ctx: &CommandContext, out: &mut Completion) -> bool {
        let lower = raw.to_ascii_lowercase();
        let Some(at) = lower.rfind("$env:") else {
            return false;
        };
        let name = &raw[at + 5..];
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return false;
        }
        let start = ctx.replace.start + at + 5;
        self.push_env(name, start..ctx.replace.end, "$env:", "", out);
        true
    }

    /// cmd: `%NAME%`.
    fn cmd_env_suggestions(&self, raw: &str, ctx: &CommandContext, out: &mut Completion) -> bool {
        // An odd number of `%` means a variable reference is open.
        if raw.matches('%').count().is_multiple_of(2) {
            return false;
        }
        let Some(at) = raw.rfind('%') else {
            return false;
        };
        let name = &raw[at + 1..];
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return false;
        }
        let start = ctx.replace.start + at + 1;
        self.push_env(name, start..ctx.replace.end, "%", "%", out);
        true
    }

    fn push_env(
        &self,
        name: &str,
        replace: Range<usize>,
        prefix: &str,
        suffix: &str,
        out: &mut Completion,
    ) {
        for v in &self.env {
            if v.value.eq_ignore_ascii_case(name)
                || !v
                    .value
                    .starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            {
                continue;
            }
            let Some(bonus) = match_bonus(name, &v.value) else {
                continue;
            };
            out.suggestions.push(Suggestion {
                text: format!("{}{suffix}", v.value),
                replace: replace.clone(),
                label: format!("{prefix}{}{suffix}", v.value),
                description: v.description.clone(),
                kind: SuggestionKind::Value,
                score: SCORE_VALUE + bonus,
                snippet_id: None,
            });
        }
        out.replace = replace;
        name.clone_into(&mut out.current);
    }

    fn in_spec(
        &self,
        line: &str,
        ctx: &CommandContext,
        r: &Resolved<'_>,
        paths: &mut dyn PathProvider,
        out: &mut Completion,
    ) {
        let cur = ctx.current.as_str();
        let Some(&node) = r.chain.last() else { return };

        // Value of an option given as the previous word (`-n <cur>`).
        if let Some(opt) = r.pending_opt {
            if let Some(arg) = &opt.arg {
                out.expected = Some(arg.kind);
                values(ctx, &arg.values, ctx.replace.clone(), out);
                if arg.kind.is_path() {
                    path_suggestions(ctx, arg.kind == ArgKind::Directory, paths, out);
                }
            }
            return;
        }

        // `--opt=<cur>`
        if !r.options_ended
            && cur.starts_with("--")
            && let Some((name, value)) = cur.split_once('=')
        {
            if let Some(opt) = find_option(&r.chain, name, ctx.dialect)
                && let Some(arg) = &opt.arg
            {
                out.expected = Some(arg.kind);
                let raw = &line[ctx.replace.clone()];
                if raw.starts_with(&format!("{name}=")) {
                    let start = ctx.replace.start + name.len() + 1;
                    let sub_ctx = CommandContext {
                        current: value.to_owned(),
                        replace: start..ctx.replace.end,
                        ..ctx.clone()
                    };
                    values(&sub_ctx, &arg.values, sub_ctx.replace.clone(), out);
                    if arg.kind.is_path() {
                        path_suggestions(&sub_ctx, arg.kind == ArgKind::Directory, paths, out);
                    }
                }
            }
            return;
        }

        if is_option(cur, ctx.dialect) && !r.options_ended {
            option_suggestions(ctx, r, out);
            return;
        }

        if r.positional == 0 {
            for sub in &node.subcommands {
                let hit = sub
                    .names
                    .iter()
                    .find_map(|n| prefix_bonus(cur, n).map(|b| (n, b)))
                    .or_else(|| {
                        sub.names
                            .iter()
                            .find_map(|n| match_bonus(cur, n).map(|b| (n, b)))
                    });
                if let Some((name, bonus)) = hit {
                    out.suggestions.push(Suggestion {
                        text: quote_word(ctx.dialect, ctx.open_quote, name, false),
                        replace: ctx.replace.clone(),
                        label: name.clone(),
                        description: Some(sub.description.clone()),
                        kind: SuggestionKind::Subcommand,
                        score: SCORE_SUBCOMMAND + bonus,
                        snippet_id: None,
                    });
                }
            }
        }
        match node.arg_at(r.positional) {
            Some(arg) => {
                out.expected = Some(arg.kind);
                values(ctx, &arg.values, ctx.replace.clone(), out);
                if arg.kind == ArgKind::Command {
                    self.command_names(ctx, out);
                } else if arg.kind.is_path() {
                    path_suggestions(ctx, arg.kind == ArgKind::Directory, paths, out);
                }
            }
            None if node.subcommands.is_empty() && cur.is_empty() => {
                option_suggestions(ctx, r, out);
            }
            None => {}
        }
    }
}

/// What the list shows for command `name`: the spec's description, and for an alias the
/// command it stands for (`pwd` in PowerShell is `Get-Location`).
fn command_description(name: &str, spec: &CommandSpec) -> String {
    let canonical = spec.name();
    if name == canonical || name.eq_ignore_ascii_case(canonical) {
        spec.description.clone()
    } else {
        format!("{} ({canonical})", spec.description)
    }
}

/// Bonus within a band for a candidate matching `prefix`: exact-case prefix matches beat
/// case-insensitive ones, shorter candidates beat longer ones. `None` if it does not match.
fn prefix_bonus(prefix: &str, candidate: &str) -> Option<f64> {
    let len_penalty = (candidate.chars().count() as f64).min(99.0) / 100.0;
    if candidate.starts_with(prefix) {
        Some(5.0 - len_penalty)
    } else if candidate
        .get(..prefix.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
    {
        Some(2.0 - len_penalty)
    } else {
        None
    }
}

/// Bonus for a command run `count` times (from the history), added to a prefix match's: below
/// 1.5, so a case-insensitive match never passes an exact-case one, but enough for a command
/// in use to pass a shorter one that is not.
fn usage_bonus(count: u32) -> f64 {
    let n = f64::from(count);
    1.5 * n / (n + 3.0)
}

/// [`prefix_bonus`], or for queries of two or more characters a fuzzy (subsequence) match
/// ranked well below prefix matches.
fn match_bonus(query: &str, candidate: &str) -> Option<f64> {
    if let Some(b) = prefix_bonus(query, candidate) {
        return Some(b);
    }
    if query.chars().count() < 2 || !query.is_ascii() {
        return None;
    }
    // Typing starts with the first letter: `chk` may mean `checkout`, not `bucket`.
    let (Some(q0), Some(c0)) = (query.bytes().next(), candidate.bytes().next()) else {
        return None;
    };
    if !q0.eq_ignore_ascii_case(&c0) {
        return None;
    }
    let q = query.to_ascii_lowercase();
    fuzzy_quality(q.as_bytes(), candidate.as_bytes()).map(|quality| -40.0 + 10.0 * quality)
}

/// Fuzzy match for long options, ignoring the dashes: needs three letters after `--`.
fn option_fuzzy(query: &str, candidate: &str) -> Option<f64> {
    let (q, c) = (query.strip_prefix("--")?, candidate.strip_prefix("--")?);
    if q.len() < 3 {
        return None;
    }
    match_bonus(q, c)
}

fn values(ctx: &CommandContext, vals: &[String], replace: Range<usize>, out: &mut Completion) {
    for v in vals {
        if let Some(bonus) = match_bonus(&ctx.current, v) {
            out.suggestions.push(Suggestion {
                text: quote_word(ctx.dialect, ctx.open_quote, v, false),
                replace: replace.clone(),
                label: v.clone(),
                description: None,
                kind: SuggestionKind::Value,
                score: SCORE_VALUE + bonus,
                snippet_id: None,
            });
        }
    }
}

fn option_suggestions(ctx: &CommandContext, r: &Resolved<'_>, out: &mut Completion) {
    let cur = ctx.current.as_str();
    let long_only = cur.starts_with("--");
    let mut seen: Vec<&str> = Vec::new();
    for (depth, node) in r.chain.iter().rev().enumerate() {
        for opt in &node.options {
            let canonical = opt.names[0].as_str();
            if seen.contains(&canonical) {
                continue;
            }
            seen.push(canonical);
            if !opt.repeat && r.used.contains(&canonical) {
                continue;
            }
            let pick = opt
                .names
                .iter()
                .filter(|n| !long_only || n.starts_with("--"))
                .find_map(|n| prefix_bonus(cur, n).map(|b| (n, b)))
                .or_else(|| {
                    // `--fwl` finds `--force-with-lease`.
                    opt.names
                        .iter()
                        .find_map(|n| option_fuzzy(cur, n).map(|b| (n, b)))
                });
            if let Some((name, bonus)) = pick {
                if name == cur {
                    continue;
                }
                out.suggestions.push(Suggestion {
                    text: name.clone(),
                    replace: ctx.replace.clone(),
                    label: opt.names.join(", "),
                    description: Some(opt.description.clone()),
                    kind: SuggestionKind::Option,
                    // Options of the innermost subcommand first.
                    score: SCORE_OPTION + bonus - depth as f64,
                    snippet_id: None,
                });
            }
        }
    }
}

fn path_suggestions(
    ctx: &CommandContext,
    directories_only: bool,
    paths: &mut dyn PathProvider,
    out: &mut Completion,
) {
    let cur = ctx.current.as_str();
    let windows = ctx.dialect.is_windows();
    let split = if windows {
        cur.rfind(['/', '\\'])
    } else {
        cur.rfind('/')
    };
    let (dir, partial) = match split {
        Some(i) => (&cur[..=i], &cur[i + 1..]),
        // `C:` alone is the current directory of drive C; complete it as its root.
        None if windows && is_drive(cur) => {
            out.needs_paths = None;
            out.suggestions.push(Suggestion {
                text: quote_word(ctx.dialect, ctx.open_quote, &format!("{cur}\\"), true),
                replace: ctx.replace.clone(),
                label: format!("{cur}\\"),
                description: None,
                kind: SuggestionKind::Path,
                score: SCORE_PATH,
                snippet_id: None,
            });
            return;
        }
        None => ("", cur),
    };
    // Windows: keep the separator the user types (backslash unless they use slashes).
    let sep = if windows && !dir.ends_with('/') {
        '\\'
    } else {
        '/'
    };
    let Some(entries) = paths.list_dir(dir) else {
        out.needs_paths = Some(NeedsPaths {
            dir: dir.to_owned(),
            directories_only,
        });
        return;
    };
    let show_hidden = partial.starts_with('.');
    for e in entries.iter().take(MAX_ENTRIES) {
        if e.name.is_empty()
            || e.name == "."
            || e.name == ".."
            || e.name.contains('/')
            || (windows && e.name.contains('\\'))
            || has_control(&e.name)
        {
            continue;
        }
        if directories_only && !e.is_dir {
            continue;
        }
        if e.name.starts_with('.') && !show_hidden {
            continue;
        }
        let Some(bonus) = prefix_bonus(partial, &e.name) else {
            continue;
        };
        let mut value = format!("{dir}{}", e.name);
        if e.is_dir {
            value.push(sep);
        }
        out.suggestions.push(Suggestion {
            text: quote_word(ctx.dialect, ctx.open_quote, &value, e.is_dir),
            replace: ctx.replace.clone(),
            label: if e.is_dir {
                format!("{}{sep}", e.name)
            } else {
                e.name.clone()
            },
            description: None,
            kind: SuggestionKind::Path,
            score: SCORE_PATH + bonus + if e.is_dir { 0.5 } else { 0.0 },
            snippet_id: None,
        });
    }
}

/// Whether a word is an option: `-x`, and in cmd also `/x`.
fn is_option(word: &str, dialect: Dialect) -> bool {
    word.starts_with('-') || (dialect == Dialect::Cmd && word.starts_with('/'))
}

/// Whether `s` is a drive letter with its colon, like `C:`.
fn is_drive(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Whether `s` has a control character (C0, DEL or C1): file names, generator output and
/// remote command names with one are not offered, since inserting them would send keys
/// (Enter, Ctrl+C, escape sequences) to the shell.
fn has_control(s: &str) -> bool {
    s.chars().any(char::is_control)
}

fn has_space_or_control(s: &str) -> bool {
    s.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Quotes `value` for insertion, continuing an open quote if there is one. Directories keep
/// the quote open so the user can continue typing the path (POSIX shells; PowerShell and cmd
/// close it, since an unterminated quote there waits for more lines on Enter). Control
/// characters are dropped: the text is typed into the shell.
fn quote_word(dialect: Dialect, open: Option<char>, value: &str, keep_open: bool) -> String {
    let stripped: String;
    let value = if has_control(value) {
        stripped = value.chars().filter(|c| !c.is_control()).collect();
        stripped.as_str()
    } else {
        value
    };
    match dialect {
        Dialect::Posix => {}
        Dialect::PowerShell => return ps_quote(open, value),
        Dialect::Cmd => return cmd_quote(open, value),
    }
    match open {
        Some('\'') => {
            let mut s = format!("'{}", value.replace('\'', "'\\''"));
            if !keep_open {
                s.push('\'');
            }
            s
        }
        Some('"') => {
            let mut s = String::from("\"");
            for c in value.chars() {
                if matches!(c, '"' | '\\' | '$' | '`') {
                    s.push('\\');
                }
                s.push(c);
            }
            if !keep_open {
                s.push('"');
            }
            s
        }
        _ => {
            let mut s = String::with_capacity(value.len());
            for (i, c) in value.chars().enumerate() {
                let tilde_home = i == 0 && c == '~';
                if !tilde_home
                    && (c.is_whitespace()
                        || matches!(
                            c,
                            '\'' | '"'
                                | '\\'
                                | '$'
                                | '`'
                                | '&'
                                | '|'
                                | ';'
                                | '<'
                                | '>'
                                | '('
                                | ')'
                                | '*'
                                | '?'
                                | '['
                                | ']'
                                | '{'
                                | '}'
                                | '!'
                                | '#'
                        ))
                {
                    s.push('\\');
                }
                s.push(c);
            }
            s
        }
    }
}

/// The characters PowerShell takes as a single quote: `'` and its typographic forms.
fn is_ps_single_quote(c: char) -> bool {
    matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}')
}

/// The characters PowerShell takes as a double quote: `"` and its typographic forms.
fn is_ps_double_quote(c: char) -> bool {
    matches!(c, '"' | '\u{201C}' | '\u{201D}' | '\u{201E}')
}

/// PowerShell: single quotes (a quote inside doubled) when the word needs any; `~` at the
/// start stays outside so it still means the home directory.
fn ps_quote(open: Option<char>, value: &str) -> String {
    let special = |c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '\'' | '"'
                    | '`'
                    | '$'
                    | '&'
                    | '|'
                    | ';'
                    | '<'
                    | '>'
                    | '('
                    | ')'
                    | '{'
                    | '}'
                    | '@'
                    | '#'
                    | ','
                    | '['
                    | ']'
            )
            || is_ps_single_quote(c)
            || is_ps_double_quote(c)
    };
    // PowerShell ends a quoted string at any of its quote characters, typographic ones
    // included, so each of them is escaped (doubled, or after a backtick), not just the ASCII one.
    let single = |v: &str| {
        let mut s = String::from("'");
        for c in v.chars() {
            if is_ps_single_quote(c) {
                s.push(c);
            }
            s.push(c);
        }
        s.push('\'');
        s
    };
    match open {
        Some('"') => {
            let mut s = String::from("\"");
            for c in value.chars() {
                if matches!(c, '`' | '$') || is_ps_double_quote(c) {
                    s.push('`');
                }
                s.push(c);
            }
            s.push('"');
            s
        }
        Some(_) => single(value),
        None if value.chars().any(special) => match value.strip_prefix('~') {
            Some(rest) if rest.starts_with(['\\', '/']) => format!("~{}", single(rest)),
            _ => single(value),
        },
        None => value.to_owned(),
    }
}

/// cmd: double quotes around the word when it needs them.
fn cmd_quote(open: Option<char>, value: &str) -> String {
    let special = |c: char| {
        c.is_whitespace() || matches!(c, '&' | '|' | '<' | '>' | '^' | '(' | ')' | ',' | ';' | '=')
    };
    if open.is_some() || value.chars().any(special) {
        format!("\"{}\"", value.replace('"', ""))
    } else {
        value.to_owned()
    }
}

/// Deduplicates by (text, range), sorts best first and truncates.
/// Commands that change the working directory to their argument.
const CD_COMMANDS: &[&str] = &["cd", "chdir", "pushd", "set-location", "sl"];

/// Whether `command` changes to a relative directory that a listing at hand shows is not there
/// (the command was run in another directory). Unknown when no listing on the way is at hand.
fn missing_directory(command: &str, windows: bool, paths: &mut dyn PathProvider) -> bool {
    let mut words = command.split_whitespace();
    let Some(name) = words.next() else {
        return false;
    };
    if !CD_COMMANDS.iter().any(|c| name.eq_ignore_ascii_case(c)) {
        return false;
    }
    let rest: Vec<&str> = words.collect();
    // `cd /d D:\x` (cmd) and options: only the plain form is checked.
    let [arg] = rest.as_slice() else {
        return false;
    };
    let arg = arg.trim_matches(['"', '\'']);
    let is_sep = |c: char| c == '/' || (windows && c == '\\');
    let absolute = arg.starts_with(is_sep)
        || arg.starts_with(['~', '$', '%', '-'])
        || (windows && arg.as_bytes().get(1) == Some(&b':'));
    if arg.is_empty() || absolute {
        return false;
    }
    let parts: Vec<&str> = arg.split(is_sep).filter(|p| !p.is_empty()).collect();
    // From the deepest directory on the way that has a listing: the next name must be in it.
    let sep = if windows && !arg.contains('/') {
        '\\'
    } else {
        '/'
    };
    for depth in (0..parts.len()).rev() {
        let head = &parts[..depth];
        if head.iter().any(|p| *p == "." || *p == "..") {
            continue;
        }
        let next = parts[depth];
        if next == "." || next == ".." {
            continue;
        }
        let mut dir = String::new();
        for p in head {
            dir.push_str(p);
            dir.push(sep);
        }
        if let Some(entries) = paths.list_dir(&dir) {
            let found = entries.iter().any(|e| {
                e.is_dir
                    && if windows {
                        e.name.eq_ignore_ascii_case(next)
                    } else {
                        e.name == next
                    }
            });
            return !found;
        }
    }
    false
}

fn finalize(v: &mut Vec<Suggestion>, limit: usize) {
    v.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then(a.kind.cmp(&b.kind))
            .then_with(|| a.label.cmp(&b.label))
            .then_with(|| a.text.cmp(&b.text))
    });
    let mut seen = std::collections::HashSet::new();
    v.retain(|s| seen.insert((s.text.clone(), s.replace.start, s.replace.end)));
    // History ranks last; its best match stays at the end of a full list (the app's inline
    // suggestion continues the line from it).
    let history = v
        .iter()
        .position(|s| s.kind == SuggestionKind::History)
        .filter(|&i| i >= limit);
    if let Some(i) = history {
        let best = v.swap_remove(i);
        v.truncate(limit.saturating_sub(1));
        v.push(best);
    } else {
        v.truncate(limit);
    }
}

/// The spec position reached by the complete words before the cursor.
struct Resolved<'s> {
    /// Command, then nested subcommands.
    chain: Vec<&'s CommandSpec>,
    /// Number of positional arguments seen at the innermost node.
    positional: usize,
    /// An option whose value is the word being completed.
    pending_opt: Option<&'s OptionSpec>,
    /// Canonical names of options already given.
    used: Vec<&'s str>,
    options_ended: bool,
}

enum Position<'s> {
    /// Completing the command name itself.
    CommandName,
    /// The command has no spec.
    Unknown(String),
    InSpec(Resolved<'s>),
}

fn find_option<'s>(
    chain: &[&'s CommandSpec],
    word: &str,
    dialect: Dialect,
) -> Option<&'s OptionSpec> {
    chain.iter().rev().find_map(|c| {
        c.option(word).or_else(|| {
            // PowerShell parameters ignore case.
            (dialect == Dialect::PowerShell).then(|| {
                c.options
                    .iter()
                    .find(|o| o.names.iter().any(|n| n.eq_ignore_ascii_case(word)))
            })?
        })
    })
}

/// The command name of a command word: its file name, and on Windows without the
/// extension that makes it a program (`C:\\Git\\git.exe` is `git`).
fn command_name(word: &str, dialect: Dialect) -> &str {
    if !dialect.is_windows() {
        return word.rsplit('/').next().unwrap_or(word);
    }
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let lower = base.to_ascii_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".com", ".ps1"] {
        if lower.ends_with(ext) && base.len() > ext.len() {
            return &base[..base.len() - ext.len()];
        }
    }
    base
}

fn is_assignment(w: &str) -> bool {
    w.split_once('=').is_some_and(|(n, _)| {
        !n.is_empty()
            && !n.starts_with(|c: char| c.is_ascii_digit())
            && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

fn resolve<'s>(specs: &'s SpecSet, words: &[String], dialect: Dialect) -> Position<'s> {
    let mut words = words;
    loop {
        while words.first().is_some_and(|w| is_assignment(w)) {
            words = &words[1..];
        }
        let Some(first) = words.first() else {
            return Position::CommandName;
        };
        let name = command_name(first, dialect);
        let spec = if dialect.is_windows() {
            specs.get_ignore_case(name)
        } else {
            specs.get(name)
        };
        let Some(spec) = spec else {
            return Position::Unknown(name.to_owned());
        };
        let mut r = Resolved {
            chain: vec![spec],
            positional: 0,
            pending_opt: None,
            used: Vec::new(),
            options_ended: false,
        };
        let mut restart = None;
        let mut i = 1;
        while i < words.len() {
            let w = words[i].as_str();
            let node = r.chain[r.chain.len() - 1];
            if !r.options_ended && w == "--" {
                r.options_ended = true;
                i += 1;
                continue;
            }
            if !r.options_ended && w.len() > 1 && is_option(w, dialect) {
                let name = w.split('=').next().unwrap_or(w);
                if let Some(opt) = find_option(&r.chain, name, dialect) {
                    r.used.push(opt.names[0].as_str());
                    if opt.arg.is_some() && !w.contains('=') {
                        if i + 1 < words.len() {
                            i += 2;
                        } else {
                            r.pending_opt = Some(opt);
                            i += 1;
                        }
                        continue;
                    }
                }
                i += 1;
                continue;
            }
            if r.positional == 0
                && let Some(sub) = node.subcommand(w)
            {
                r.chain.push(sub);
                i += 1;
                continue;
            }
            if node.wrapper
                && node
                    .arg_at(r.positional)
                    .is_some_and(|a| a.kind == ArgKind::Command)
            {
                restart = Some(i);
                break;
            }
            r.positional += 1;
            i += 1;
        }
        match restart {
            Some(i) => words = &words[i..],
            None => return Position::InSpec(r),
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    const NOW: i64 = 1_700_000_000;

    fn labels(c: &Completion) -> Vec<&str> {
        c.suggestions.iter().map(|s| s.label.as_str()).collect()
    }

    fn texts(c: &Completion) -> Vec<&str> {
        c.suggestions.iter().map(|s| s.text.as_str()).collect()
    }

    struct Fs;
    impl PathProvider for Fs {
        fn list_dir(&mut self, dir: &str) -> Option<Vec<PathEntry>> {
            let e = |n: &str, d: bool| PathEntry {
                name: n.into(),
                is_dir: d,
            };
            match dir {
                "" => Some(vec![
                    e("src", true),
                    e("README.md", false),
                    e("My Docs", true),
                    e(".git", true),
                    e("scripts", true),
                ]),
                "/etc/" => Some(vec![e("nginx", true), e("hosts", false)]),
                _ => None,
            }
        }
    }

    #[test]
    fn command_names_from_specs() {
        let c = Completer::new().complete("syst", 4, NOW);
        assert_eq!(labels(&c)[0], "systemctl");
        assert_eq!(c.expected, Some(ArgKind::Command));
        assert_eq!(c.replace, 0..4);
    }

    #[test]
    fn subcommands_and_options() {
        let comp = Completer::new();
        let c = comp.complete("git che", 7, NOW);
        assert_eq!(labels(&c), ["checkout", "cherry-pick"]);
        assert_eq!(c.suggestions[0].replace, 4..7);
        assert_eq!(c.suggestions[0].kind, SuggestionKind::Subcommand);

        let c = comp.complete("git commit --am", 15, NOW);
        assert_eq!(texts(&c), ["--amend"]);
        let c = comp.complete("git commit -m x --a", 19, NOW);
        assert!(texts(&c).contains(&"--amend"));
        assert!(texts(&c).contains(&"--all"));
        // Already used non-repeatable options are not offered again.
        let c = comp.complete("git commit --amend --a", 22, NOW);
        assert!(!texts(&c).contains(&"--amend"));
        // Aliased subcommands.
        let c = comp.complete("git remote r", 12, NOW);
        assert!(labels(&c).contains(&"remove"));
        assert!(labels(&c).contains(&"rename"));
    }

    #[test]
    fn option_values_and_enums() {
        let comp = Completer::new();
        let c = comp.complete("journalctl -p e", 15, NOW);
        assert_eq!(labels(&c), ["err", "emerg"]);
        assert_eq!(c.expected, Some(ArgKind::Enum));
        let c = comp.complete("journalctl -u ", 14, NOW);
        assert_eq!(c.expected, Some(ArgKind::Service));
        let c = comp.complete("kubectl get pods -o y", 21, NOW);
        assert_eq!(texts(&c), ["yaml"]);
        let c = comp.complete("docker run --restart=un", 23, NOW);
        assert_eq!(texts(&c), ["unless-stopped"]);
        assert_eq!(c.suggestions[0].replace, 21..23);
    }

    #[test]
    fn dynamic_kinds_are_reported_and_mergeable() {
        let comp = Completer::new();
        let mut c = comp.complete("git checkout ma", 15, NOW);
        assert_eq!(c.expected, Some(ArgKind::Ref));
        c.add_values(["main", "master", "feature/x"]);
        assert_eq!(labels(&c), ["main", "master"]);
        let c = comp.complete("systemctl restart ng", 20, NOW);
        assert_eq!(c.expected, Some(ArgKind::Service));
        let c = comp.complete("kill -9 ", 8, NOW);
        assert_eq!(c.expected, Some(ArgKind::Process));
    }

    #[test]
    fn sudo_and_wrappers_delegate() {
        let comp = Completer::new();
        let c = comp.complete("sudo systemctl st", 17, NOW);
        assert!(labels(&c).contains(&"status"));
        assert!(labels(&c).contains(&"start"));
        let c = comp.complete("sudo -u postgres ps", 19, NOW);
        assert!(labels(&c).contains(&"psql"));
        let c = comp.complete("sudo -u ", 8, NOW);
        assert_eq!(c.expected, Some(ArgKind::User));
        let c = comp.complete("FOO=1 nohup docker ps -", 23, NOW);
        assert!(texts(&c).contains(&"-a"));
        let c = comp.complete("ls -la | grep --ignore", 22, NOW);
        assert_eq!(texts(&c), ["--ignore-case"]);
    }

    #[test]
    fn paths_async_roundtrip() {
        let comp = Completer::new();
        let c = comp.complete("cd sr", 5, NOW);
        assert_eq!(
            c.needs_paths,
            Some(NeedsPaths {
                dir: String::new(),
                directories_only: true
            })
        );
        let entries = [
            PathEntry {
                name: "src".into(),
                is_dir: true,
            },
            PathEntry {
                name: "srv.txt".into(),
                is_dir: false,
            },
        ];
        let c = comp.complete_with_entries("cd sr", 5, NOW, "", &entries);
        assert!(c.needs_paths.is_none());
        assert_eq!(texts(&c), ["src/"]);

        let c = comp.complete("cat /etc/ho", 11, NOW);
        assert_eq!(c.needs_paths.unwrap().dir, "/etc/");
        let c = comp.complete_with("cat /etc/ho", 11, NOW, &mut Fs);
        assert_eq!(texts(&c), ["/etc/hosts"]);
    }

    /// A Windows disk: `C:\Users\me` is the working directory.
    struct WinFs;
    impl PathProvider for WinFs {
        fn list_dir(&mut self, dir: &str) -> Option<Vec<PathEntry>> {
            let e = |n: &str, d: bool| PathEntry {
                name: n.into(),
                is_dir: d,
            };
            match dir {
                "" => Some(vec![
                    e("Documents", true),
                    e("Downloads", true),
                    e("My Projects", true),
                    e("notes.txt", false),
                ]),
                r"Documents\" | r"documents\" => {
                    Some(vec![e("Projects", true), e("cv.pdf", false)])
                }
                r"C:\" => Some(vec![e("Program Files", true), e("Windows", true)]),
                "C:/" => Some(vec![e("Windows", true)]),
                _ => None,
            }
        }
    }

    fn ps() -> Completer {
        let mut c = Completer::new();
        c.set_dialect(Dialect::PowerShell);
        c
    }

    #[test]
    fn powershell_cd_completes_directories_with_backslashes() {
        let comp = ps();
        let c = comp.complete_with("cd Doc", 6, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"Documents\"]);
        assert_eq!(labels(&c), [r"Documents\"]);
        // Windows names ignore case.
        let c = comp.complete_with("cd doc", 6, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"Documents\"]);
        // A backslash separates directories; it is not an escape.
        let c = comp.complete_with(r"cd Documents\Pr", 15, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"Documents\Projects\"]);
        assert_eq!(c.suggestions[0].replace, 3..15);
        let c = comp.complete(r"cd Documents\Pr", 15, NOW);
        assert_eq!(c.needs_paths.unwrap().dir, r"Documents\");
        // Absolute paths and the separator the user types.
        let c = comp.complete_with(r"Set-Location C:\W", 17, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"C:\Windows\"]);
        let c = comp.complete_with("cd C:/W", 7, NOW, &mut WinFs);
        assert_eq!(texts(&c), ["C:/Windows/"]);
        // Only directories for cd.
        let c = comp.complete_with("cd n", 4, NOW, &mut WinFs);
        assert!(c.suggestions.is_empty());
        // A bare drive gets its root.
        let c = comp.complete_with("cd C:", 5, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"C:\"]);
    }

    #[test]
    fn powershell_quotes_with_single_quotes() {
        let comp = ps();
        let c = comp.complete_with("cd My", 5, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"'My Projects\'"]);
        let c = comp.complete_with("cd 'My", 6, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"'My Projects\'"]);
        assert_eq!(c.suggestions[0].replace, 3..6);
        let c = comp.complete_with(r"cd C:\Pro", 9, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"'C:\Program Files\'"]);
        // A closed quote in the middle of the word is read through.
        let line = r"cd 'C:\Program Files\'x";
        let c = comp.complete(line, line.len(), NOW);
        assert_eq!(c.needs_paths.unwrap().dir, r"C:\Program Files\");
        assert_eq!(ps_quote(None, "it's"), "'it''s'");
        assert_eq!(ps_quote(None, r"~\a b"), r"~'\a b'");
        assert_eq!(cmd_quote(None, "a b"), "\"a b\"");
    }

    #[test]
    fn powershell_quoting_escapes_typographic_quotes() {
        // PowerShell ends a quoted string at any of these: each must be escaped.
        for q in ['\u{2018}', '\u{2019}', '\u{201A}', '\u{201B}'] {
            let name = format!("a{q};calc;{q}.txt");
            assert_eq!(ps_quote(None, &name), format!("'a{q}{q};calc;{q}{q}.txt'"));
            assert_eq!(
                ps_quote(Some('\''), &name),
                format!("'a{q}{q};calc;{q}{q}.txt'")
            );
        }
        for q in ['\u{201C}', '\u{201D}', '\u{201E}'] {
            let name = format!("x{q};calc;{q}");
            assert_eq!(ps_quote(Some('"'), &name), format!("\"x`{q};calc;`{q}\""));
            // A bare word with one of them is quoted.
            assert_eq!(ps_quote(None, &format!("a{q}b")), format!("'a{q}b'"));
        }
        assert_eq!(ps_quote(Some('"'), "a\"$b`"), "\"a`\"`$b``\"");
    }

    #[test]
    fn powershell_aliases_use_cmdlet_specs() {
        let comp = ps();
        let c = comp.complete("ls -Rec", 7, NOW);
        assert_eq!(labels(&c), ["-Recurse"]);
        let c = comp.complete("Get-ChildItem -rec", 18, NOW);
        assert_eq!(labels(&c), ["-Recurse"]);
        let c = comp.complete("get-chi", 7, NOW);
        assert!(labels(&c).contains(&"Get-ChildItem"));
        // Parameters are case-insensitive, so `-path` takes a value.
        let c = comp.complete_with("gci -path Doc", 13, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"Documents\"]);
        // Programs keep their specs, called with or without `.exe`.
        let c = comp.complete("git.exe chec", 12, NOW);
        assert!(labels(&c).contains(&"checkout"));
        let line = r"C:\Tools\Git.EXE chec";
        let c = comp.complete(line, line.len(), NOW);
        assert!(labels(&c).contains(&"checkout"));
    }

    #[test]
    fn windows_environment_variables() {
        let mut comp = ps();
        comp.set_environment([("USERPROFILE", None), ("PATH", None)]);
        let c = comp.complete("echo $env:USER", 14, NOW);
        assert_eq!(texts(&c), ["USERPROFILE"]);
        assert_eq!(c.suggestions[0].replace, 10..14);
        assert_eq!(labels(&c), ["$env:USERPROFILE"]);
        comp.set_dialect(Dialect::Cmd);
        let c = comp.complete("echo %USER", 10, NOW);
        assert_eq!(texts(&c), ["USERPROFILE%"]);
        let c = comp.complete("echo %USERPROFILE% x", 20, NOW);
        assert!(
            c.suggestions
                .iter()
                .all(|s| s.kind != SuggestionKind::Value)
        );
    }

    fn known(names: &[&str]) -> Vec<KnownCommand> {
        names
            .iter()
            .map(|n| KnownCommand {
                name: (*n).to_owned(),
                description: None,
            })
            .collect()
    }

    #[test]
    fn cmd_offers_only_what_cmd_has() {
        let mut comp = Completer::new();
        comp.set_dialect(Dialect::Cmd);
        comp.set_commands(known(&["git", "where", "notepad"]));
        // `pwd` is bash's and PowerShell's, not cmd's.
        let c = comp.complete("pw", 2, NOW);
        assert!(!labels(&c).contains(&"pwd"), "{:?}", labels(&c));
        // POSIX specs only once installed: git is, grep is not.
        assert!(labels(&comp.complete("gi", 2, NOW)).contains(&"git"));
        assert!(!labels(&comp.complete("gre", 3, NOW)).contains(&"grep"));
        // cmd's own commands and builtins.
        let c = comp.complete("cl", 2, NOW);
        assert_eq!(labels(&c).first(), Some(&"cls"), "{:?}", labels(&c));
        assert!(labels(&comp.complete("tasklis", 7, NOW)).contains(&"tasklist"));
        assert!(!labels(&comp.complete("Get-Chi", 7, NOW)).contains(&"Get-ChildItem"));
    }

    #[test]
    fn offers_termwires_own_commands() {
        for mut comp in [Completer::new(), ps()] {
            // Found on `PATH`: other commands starting with `tw`, but not `tw` (a function).
            comp.set_commands(known(&["twiggy", "twilio", "ls"]));
            let c = comp.complete("tw", 2, NOW);
            assert_eq!(labels(&c).first(), Some(&"tw"), "{:?}", labels(&c));
            assert!(labels(&comp.complete("termwire-o", 10, NOW)).contains(&"termwire-open"));
            let c = comp.complete("tw o", 4, NOW);
            assert!(labels(&c).contains(&"open"), "{:?}", labels(&c));
        }
        let mut comp = Completer::new();
        comp.set_commands(known(&["ls"]));
        let c = comp.complete("termw", 5, NOW);
        assert!(labels(&c).contains(&"termwire"), "{:?}", labels(&c));
    }

    #[test]
    fn powershell_has_its_aliases() {
        let mut comp = ps();
        comp.set_commands(known(&["git"]));
        assert!(labels(&comp.complete("pw", 2, NOW)).contains(&"pwd"));
        assert!(labels(&comp.complete("Get-Chi", 7, NOW)).contains(&"Get-ChildItem"));
        assert!(!labels(&comp.complete("systemc", 7, NOW)).contains(&"systemctl"));
    }

    #[test]
    fn other_systems_tools_are_left_out() {
        let mut comp = Completer::new();
        comp.set_commands(known(&["ls", "pkill"]));
        // On Linux: no pbcopy, but pgrep (not found, may be elsewhere) still ranks lower.
        let c = comp.complete("p", 1, NOW);
        assert!(!labels(&c).contains(&"pbcopy"), "{:?}", labels(&c));
        assert!(labels(&comp.complete("pgr", 3, NOW)).contains(&"pgrep"));
        // Commands unknown: everything is offered.
        assert!(labels(&Completer::new().complete("pbc", 3, NOW)).contains(&"pbcopy"));
    }

    #[test]
    fn history_cd_to_a_directory_that_is_not_here_is_left_out() {
        let mut comp = Completer::new();
        comp.set_dialect(Dialect::Cmd);
        comp.history_mut()
            .record(r"cd Documents\Projects\modport\", Some(NOW - 10));
        comp.history_mut().record(r"cd obs\", Some(NOW - 20));
        let here = [
            PathEntry {
                name: "obs".into(),
                is_dir: true,
            },
            PathEntry {
                name: "Xfer".into(),
                is_dir: true,
            },
        ];
        let history = |c: &Completion| -> Vec<String> {
            c.suggestions
                .iter()
                .filter(|s| s.kind == SuggestionKind::History)
                .map(|s| s.text.clone())
                .collect()
        };
        // In Documents: no Documents folder here, so only `cd obs\` is offered.
        let c = comp.complete_with_entries("cd ", 3, NOW, "", &here);
        assert_eq!(history(&c), [r"cd obs\"]);
        // Without a listing it cannot tell, and keeps both.
        let c = comp.complete("cd", 2, NOW);
        assert_eq!(history(&c).len(), 2);
        // In the home folder, where Documents is.
        let home = [PathEntry {
            name: "Documents".into(),
            is_dir: true,
        }];
        let c = comp.complete_with_entries("cd ", 3, NOW, "", &home);
        assert!(history(&c).contains(&r"cd Documents\Projects\modport\".to_owned()));
    }

    #[test]
    fn history_of_other_shells_is_left_out() {
        let mut comp = Completer::new();
        comp.set_dialect(Dialect::Cmd);
        comp.set_commands(known(&["git"]));
        for (cmd, t) in [
            ("pwd", 10),
            ("ls -la", 9),
            ("Get-ChildItem", 8),
            ("git status", 7),
            ("dir /s", 6),
            ("myalias run", 5),
        ] {
            comp.history_mut().record(cmd, Some(NOW - t));
        }
        let all = |c: &Completer| {
            labels(&c.complete("", 0, NOW))
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let got = all(&comp);
        assert!(got.contains(&"git status".to_owned()), "{got:?}");
        assert!(got.contains(&"dir /s".to_owned()), "{got:?}");
        assert!(got.contains(&"myalias run".to_owned()), "{got:?}");
        for gone in ["pwd", "ls -la", "Get-ChildItem"] {
            assert!(!got.contains(&gone.to_owned()), "{gone} in {got:?}");
        }
        // PowerShell has all of them (pwd, ls and dir are its aliases).
        comp.set_dialect(Dialect::PowerShell);
        let got = all(&comp);
        for kept in ["pwd", "ls -la", "Get-ChildItem", "dir /s"] {
            assert!(got.contains(&kept.to_owned()), "{kept} not in {got:?}");
        }
        // A POSIX shell leaves out what only Windows shells have, and keeps POSIX tools it
        // did not find (they may live outside the searched directories, like nvm's npm).
        comp.set_dialect(Dialect::Posix);
        comp.history_mut().record("npm test", Some(NOW - 1));
        let got = all(&comp);
        assert!(!got.contains(&"Get-ChildItem".to_owned()), "{got:?}");
        assert!(got.contains(&"npm test".to_owned()), "{got:?}");
        assert!(got.contains(&"ls -la".to_owned()), "{got:?}");
        // Without a list of the machine's commands, nothing is left out.
        comp.set_commands(Vec::new());
        comp.set_dialect(Dialect::Cmd);
        assert!(all(&comp).contains(&"pwd".to_owned()));
    }

    #[test]
    fn cmd_switches_and_quotes() {
        let mut comp = Completer::new();
        comp.set_dialect(Dialect::Cmd);
        let c = comp.complete("dir /", 5, NOW);
        assert!(labels(&c).contains(&"/s"));
        let c = comp.complete_with("cd My", 5, NOW, &mut WinFs);
        assert_eq!(texts(&c), ["\"My Projects\\\""]);
        let c = comp.complete_with("cd Doc", 6, NOW, &mut WinFs);
        assert_eq!(texts(&c), [r"Documents\"]);
    }

    #[test]
    fn paths_are_quoted_and_hidden_files_filtered() {
        let comp = Completer::new();
        let c = comp.complete_with("ls M", 4, NOW, &mut Fs);
        assert_eq!(texts(&c), ["My\\ Docs/"]);
        let c = comp.complete_with("ls 'M", 5, NOW, &mut Fs);
        assert_eq!(texts(&c), ["'My Docs/"]);
        assert_eq!(c.suggestions[0].replace, 3..5);
        let c = comp.complete_with("ls ", 3, NOW, &mut Fs);
        assert!(!labels(&c).contains(&".git/"));
        let c = comp.complete_with("ls .", 4, NOW, &mut Fs);
        assert_eq!(labels(&c), [".git/"]);
        // Unknown commands and redirections fall back to paths.
        let c = comp.complete_with("./configure > REA", 17, NOW, &mut Fs);
        assert_eq!(texts(&c), ["README.md"]);
        let c = comp.complete_with("frobnicate sc", 13, NOW, &mut Fs);
        assert_eq!(texts(&c), ["scripts/"]);
        let p = Dialect::Posix;
        assert_eq!(quote_word(p, None, "~/a b", false), "~/a\\ b");
        assert_eq!(quote_word(p, Some('"'), "a$b", false), "\"a\\$b\"");
        assert_eq!(quote_word(p, Some('\''), "it's", false), "'it'\\''s'");
    }

    #[test]
    fn control_characters_are_never_inserted() {
        for d in [Dialect::Posix, Dialect::PowerShell, Dialect::Cmd] {
            for open in [None, Some('\''), Some('"')] {
                let q = quote_word(d, open, "a\rb\x1b[2K\u{9b}c\x07", false);
                assert!(!q.chars().any(char::is_control), "{d:?} {open:?} {q:?}");
                assert!(q.contains("ab") && q.contains("2Kc"), "{q:?}");
            }
        }
        let comp = Completer::new();
        let entries = [
            PathEntry {
                name: "evil\rrm -rf ~".into(),
                is_dir: false,
            },
            PathEntry {
                name: "evil\x1b]0;x\x07".into(),
                is_dir: true,
            },
            PathEntry {
                name: "even".into(),
                is_dir: false,
            },
        ];
        let c = comp.complete_with_entries("cat ev", 6, NOW, "", &entries);
        assert_eq!(texts(&c), ["even"]);
        let mut c = comp.complete("git checkout ", 13, NOW);
        c.suggestions.clear();
        c.add_values(["main\r", "dev"]);
        c.add_described([("fix\x1b[A", None::<&str>), ("feat", Some("branch"))]);
        let mut t = texts(&c);
        t.sort_unstable();
        assert_eq!(t, ["dev", "feat"]);
    }

    #[test]
    fn history_and_snippets() {
        let mut comp = Completer::new();
        comp.history_mut()
            .record("git checkout -b feature/login", Some(NOW - 60));
        comp.history_mut().record("git status", Some(NOW - 30));
        comp.history_mut()
            .record("docker compose logs -f api", Some(NOW - 3600 * 48));
        let snippet = Snippet {
            id: SnippetId::new(),
            label: "Restart API".into(),
            script: "docker compose restart api".into(),
            package: None,
            tags: Vec::new(),
            targets: Vec::new(),
            run_count: 0,
            created_at: 0,
            updated_at: 0,
        };
        comp.set_snippets(std::slice::from_ref(&snippet));

        let c = comp.complete("git ch", 6, NOW);
        let hist: Vec<_> = c
            .suggestions
            .iter()
            .filter(|s| s.kind == SuggestionKind::History)
            .collect();
        assert_eq!(hist[0].text, "git checkout -b feature/login");
        assert_eq!(hist[0].replace, 0..6);
        // Everything else outranks history: it comes at the end of the list.
        assert_eq!(c.suggestions[0].kind, SuggestionKind::Subcommand);
        let first_history = c
            .suggestions
            .iter()
            .position(|s| s.kind == SuggestionKind::History)
            .unwrap();
        assert!(
            c.suggestions[first_history..]
                .iter()
                .all(|s| s.kind == SuggestionKind::History)
        );
        // A full list keeps the best history match last (for the inline suggestion).
        let mut short = Completer::new();
        short.set_limit(2);
        short
            .history_mut()
            .record("git checkout -b feature/login", Some(NOW - 60));
        let c = short.complete("git ch", 6, NOW);
        assert_eq!(c.suggestions.len(), 2);
        assert_eq!(c.suggestions[0].kind, SuggestionKind::Subcommand);
        assert_eq!(c.suggestions[1].text, "git checkout -b feature/login");

        let c = comp.complete("cd /srv && git st", 17, NOW);
        let h = c
            .suggestions
            .iter()
            .find(|s| s.kind == SuggestionKind::History)
            .unwrap();
        assert_eq!(h.text, "git status");
        assert_eq!(h.replace, 11..17);

        let c = comp.complete("rest", 4, NOW);
        let s = c
            .suggestions
            .iter()
            .find(|s| s.kind == SuggestionKind::Snippet)
            .unwrap();
        assert_eq!(s.snippet_id, Some(snippet.id));
        assert_eq!(s.text, "docker compose restart api");
        let c = comp.complete("compose restart", 15, NOW);
        assert!(
            c.suggestions
                .iter()
                .any(|s| s.kind == SuggestionKind::Snippet)
        );

        // Fuzzy history.
        let c = comp.complete("dclogs", 6, NOW);
        assert!(
            c.suggestions
                .iter()
                .any(|s| s.text == "docker compose logs -f api")
        );

        // Empty line: most frecent history first.
        let c = comp.complete("", 0, NOW);
        assert_eq!(c.suggestions[0].text, "git status");
    }

    #[test]
    fn results_are_deterministic_and_bounded() {
        let mut comp = Completer::new();
        comp.set_limit(3);
        let a = comp.complete("git ", 4, NOW);
        let b = comp.complete("git ", 4, NOW);
        assert_eq!(a, b);
        assert_eq!(a.suggestions.len(), 3);
        let json = serde_json::to_string(&a).unwrap();
        assert!(json.contains("\"kind\":\"subcommand\""));
    }

    #[test]
    fn completion_is_fast_with_50k_history() {
        let mut comp = Completer::new();
        for i in 0..50_000i64 {
            comp.history_mut().record(
                &format!("ssh deploy@host-{i} 'systemctl status app-{i}'"),
                Some(NOW - i),
            );
        }
        let mut best = std::time::Duration::MAX;
        for _ in 0..5 {
            let start = std::time::Instant::now();
            let c = comp.complete("ssh deploy@host-4", 17, NOW);
            best = best.min(start.elapsed());
            assert!(!c.suggestions.is_empty());
        }
        // Target is < 2 ms in release builds; generous bound for debug/CI machines.
        let bound = if cfg!(debug_assertions) { 300 } else { 10 };
        assert!(best.as_millis() < bound, "took {best:?}");
    }

    #[test]
    fn aws_sso_login_completes_its_options_and_profiles() {
        let comp = Completer::new();
        let at_end = |line: &str| comp.complete(line, line.len(), NOW);
        // Its own options and the ones of `aws`.
        let c = at_end("aws sso login ");
        let l = labels(&c);
        for want in [
            "--sso-session",
            "--use-device-code",
            "--no-browser",
            "--profile",
        ] {
            assert!(l.iter().any(|x| x.contains(want)), "{want} in {l:?}");
        }
        let c = at_end("aws sso login --us");
        assert_eq!(labels(&c).first().copied(), Some("--use-device-code"));
        // Their values come from the AWS configuration files.
        assert_eq!(
            at_end("aws sso login --profile ").expected,
            Some(ArgKind::Profile)
        );
        assert_eq!(at_end("aws --profile ").expected, Some(ArgKind::Profile));
        assert_eq!(
            at_end("aws sso login --sso-session ").expected,
            Some(ArgKind::Session)
        );
        assert_eq!(
            at_end("aws s3 ls --profile=").expected,
            Some(ArgKind::Profile)
        );
    }

    #[test]
    fn imported_specs_complete_quickly() {
        let comp = Completer::new();
        // Parse the specs before timing.
        let _ = comp.complete("pyenv ", 6, NOW);
        let mut best = std::time::Duration::MAX;
        for line in [
            "t",
            "tmuxinator st",
            "pyenv local ",
            "vault kv ",
            "flutter run --",
        ] {
            let start = std::time::Instant::now();
            let c = comp.complete(line, line.len(), NOW);
            best = best.min(start.elapsed());
            assert!(
                !c.suggestions.is_empty() || c.expected.is_some(),
                "nothing for {line:?}"
            );
        }
        let c = comp.complete("pyenv local ", 12, NOW);
        assert_eq!(c.expected, Some(ArgKind::Version));
        let c = comp.complete("tmuxinator start ", 17, NOW);
        assert_eq!(c.expected, Some(ArgKind::Project));
        let bound = if cfg!(debug_assertions) { 300 } else { 10 };
        assert!(best.as_millis() < bound, "took {best:?}");
    }

    #[test]
    fn a_shared_command_set_completes_like_its_own_list() {
        let found = || {
            [
                ("quuxctl", Some("executable in /usr/bin")),
                ("Quuxtool", None),
                ("git", None),
                ("quuxctl", None),
                ("bad/name", None),
            ]
            .map(|(name, description)| KnownCommand {
                name: name.into(),
                description: description.map(Into::into),
            })
        };
        let set = Arc::new(KnownCommandSet::new(found()));
        assert_eq!(
            set.commands()
                .iter()
                .map(|c| c.name.as_str())
                .collect::<Vec<_>>(),
            ["Quuxtool", "git", "quuxctl"]
        );
        for dialect in [Dialect::Posix, Dialect::PowerShell] {
            let mut own = Completer::new();
            own.set_dialect(dialect);
            own.set_commands(found());
            let mut shared = Completer::new();
            shared.set_dialect(dialect);
            shared.set_command_set(set.clone());
            for line in ["quux", "qu", "g", "quuxtool "] {
                assert_eq!(
                    labels(&own.complete(line, line.len(), NOW)),
                    labels(&shared.complete(line, line.len(), NOW)),
                    "{line}"
                );
            }
        }
        // A clone shares the history until one of them records a command.
        let mut a = Completer::new();
        a.history_mut().record("make deploy", Some(NOW));
        let mut b = a.clone();
        b.history_mut().record("make test", Some(NOW));
        assert_eq!(a.history().items().len(), 1);
        assert_eq!(b.history().items().len(), 2);
    }

    #[test]
    fn commands_found_on_the_machine() {
        let mut comp = Completer::new();
        comp.set_commands([
            KnownCommand {
                name: "quuxctl".into(),
                description: Some("executable in /usr/bin".into()),
            },
            KnownCommand {
                name: "git".into(),
                description: None,
            },
            KnownCommand {
                name: "bad/name".into(),
                description: None,
            },
        ]);
        assert_eq!(comp.commands().len(), 2);
        let c = comp.complete("quux", 4, NOW);
        assert_eq!(labels(&c), ["quuxctl"]);
        assert_eq!(
            c.suggestions[0].description.as_deref(),
            Some("executable in /usr/bin")
        );
        // A spec'd command that is not installed ranks below one that is.
        let c = comp.complete("g", 1, NOW);
        let git = c.suggestions.iter().position(|s| s.label == "git");
        let gem = c.suggestions.iter().position(|s| s.label == "gzip");
        if let (Some(git), Some(gem)) = (git, gem) {
            assert!(git < gem);
        }
    }

    #[test]
    fn a_command_typed_in_full_stays_first() {
        // PowerShell: `pwd` is an alias of Get-Location, and the machine has commands that
        // only match it fuzzily.
        let mut comp = ps();
        comp.set_commands([
            KnownCommand {
                name: "PasswordOnWakeSettingFlyout".into(),
                description: Some(r"C:\WINDOWS\system32\PasswordOnWakeSettingFlyout.exe".into()),
            },
            KnownCommand {
                name: "pwd".into(),
                description: None,
            },
        ]);
        comp.history_mut().record("pwd", Some(NOW - 10));
        comp.history_mut().record("pwd | clip", Some(NOW - 5));
        let c = comp.complete("pwd", 3, NOW);
        assert_eq!(texts(&c).first(), Some(&"pwd"), "{:?}", labels(&c));
        assert_eq!(c.suggestions[0].kind, SuggestionKind::Command);
        assert_eq!(
            c.suggestions[0].description.as_deref(),
            Some("Print the current directory (Get-Location)")
        );
        assert!(labels(&c).contains(&"PasswordOnWakeSettingFlyout"));
        // Windows shells ignore case.
        let c = comp.complete("PWD", 3, NOW);
        assert_eq!(labels(&c).first(), Some(&"pwd"));
        // POSIX shells do not, and a command found on the machine counts as well.
        let mut comp = Completer::new();
        comp.set_commands([KnownCommand {
            name: "zoxide".into(),
            description: Some("executable in /usr/bin".into()),
        }]);
        let c = comp.complete("zoxide", 6, NOW);
        assert_eq!(labels(&c).first(), Some(&"zoxide"));
        assert!(c.suggestions[0].score >= SCORE_COMMAND + EXACT_BONUS - 1.0);
        let c = comp.complete("Zoxide", 6, NOW);
        assert!(
            c.suggestions
                .iter()
                .all(|s| s.score < SCORE_COMMAND + EXACT_BONUS - 1.0)
        );
    }

    /// A Linux server with Docker's own binaries but no standalone `docker-compose`.
    fn docker_host() -> Completer {
        let mut comp = Completer::new();
        comp.set_commands(
            [
                "bash",
                "dbus-cleanup-sockets",
                "docker",
                "docker-proxy",
                "dockerd",
                "dockerd-rootless-setuptool.sh",
                "dockerd-rootless.sh",
                "dotlockfile",
                "ls",
            ]
            .map(|n| KnownCommand {
                name: n.into(),
                description: Some(format!("/usr/bin/{n}")),
            }),
        );
        comp
    }

    #[test]
    fn command_names_starting_with_the_word_come_first() {
        let comp = docker_host();
        let c = comp.complete("dock", 4, NOW);
        let l = labels(&c);
        assert_eq!(
            l[..5],
            [
                "docker",
                "dockerd",
                "docker-proxy",
                "dockerd-rootless.sh",
                "dockerd-rootless-setuptool.sh"
            ],
            "{l:?}"
        );
        // Spec'd but not installed: after those that are, still before anything fuzzy.
        assert!(l.contains(&"docker-compose"), "{l:?}");
        // With that many names starting with `dock`, names that only contain its letters are
        // left out.
        assert!(!l.contains(&"dotlockfile"), "{l:?}");
        assert!(!l.contains(&"dbus-cleanup-sockets"), "{l:?}");
        // With few, they are offered, after every name starting with the word.
        let c = comp.complete("dotl", 4, NOW);
        assert_eq!(labels(&c).first(), Some(&"dotlockfile"));
        let c = comp.complete("dbcl", 4, NOW);
        assert!(
            labels(&c).contains(&"dbus-cleanup-sockets"),
            "{:?}",
            labels(&c)
        );
    }

    #[test]
    fn fuzzy_command_names_never_pass_prefix_matches() {
        let mut comp = Completer::new();
        comp.set_commands([KnownCommand {
            name: "dotlockfile".into(),
            description: None,
        }]);
        // `docker` and `docker-compose` have specs but are not on this machine.
        let c = comp.complete("dock", 4, NOW);
        let l = labels(&c);
        let fuzzy = l.iter().position(|n| *n == "dotlockfile").unwrap();
        for name in ["docker", "docker-compose"] {
            let at = l.iter().position(|n| *n == name).unwrap();
            assert!(at < fuzzy, "{l:?}");
        }
    }

    #[test]
    fn commands_in_use_rank_first() {
        let mut comp = docker_host();
        for _ in 0..5 {
            comp.history_mut()
                .record("dockerd-rootless.sh install", Some(NOW - 60));
        }
        let c = comp.complete("dock", 4, NOW);
        // Above the shorter `dockerd` and `docker-proxy`, which were never run.
        let l = labels(&c);
        let used = l.iter().position(|n| *n == "dockerd-rootless.sh").unwrap();
        let unused = l.iter().position(|n| *n == "dockerd").unwrap();
        assert!(used < unused, "{l:?}");
    }

    #[test]
    fn fuzzy_subcommands_and_long_options() {
        let comp = Completer::new();
        let c = comp.complete("git chkout", 10, NOW);
        assert!(labels(&c).contains(&"checkout"), "{:?}", labels(&c));
        let c = comp.complete("git push --fwl", 14, NOW);
        assert_eq!(texts(&c).first(), Some(&"--force-with-lease"));
        // Prefix matches beat fuzzy ones.
        let c = comp.complete("git st", 6, NOW);
        assert!(labels(&c)[0].starts_with("st"));
    }

    #[test]
    fn environment_variables() {
        let mut comp = Completer::new();
        comp.set_environment([("MY_TOKEN_FILE", Some("/run/x")), ("MYSQL_HOST", None)]);
        let line = "echo $MY";
        let c = comp.complete(line, line.len(), NOW);
        assert_eq!(labels(&c)[..2], ["$MYSQL_HOST", "$MY_TOKEN_FILE"]);
        assert_eq!(c.suggestions[0].replace, 6..8);
        assert_eq!(c.suggestions[0].text, "MYSQL_HOST");
        let line = "cd \"${HO";
        let c = comp.complete(line, line.len(), NOW);
        assert_eq!(texts(&c), ["HOME}", "HOSTNAME}"]);
        // Not inside single quotes.
        let line = "echo '$HO";
        let c = comp.complete(line, line.len(), NOW);
        assert!(!texts(&c).contains(&"HOME"));
    }

    #[test]
    fn command_path_names_the_command() {
        let comp = Completer::new();
        let line = "sudo git checkout ";
        let c = comp.complete(line, line.len(), NOW);
        assert_eq!(c.command_path, ["git", "checkout"]);
        let line = "mytool --x ";
        let c = comp.complete(line, line.len(), NOW);
        assert_eq!(c.command_path, ["mytool"]);
        let mut c = comp.complete("git checkout ma", 15, NOW);
        assert_eq!(c.expected, Some(ArgKind::Ref));
        c.add_described([
            ("main", Some("current branch")),
            ("feature/x", None),
            ("master", None),
        ]);
        assert_eq!(labels(&c), ["main", "master"]);
        assert_eq!(
            c.suggestions[0].description.as_deref(),
            Some("current branch")
        );
    }

    #[test]
    fn never_panics_on_odd_input() {
        let comp = Completer::new();
        for line in [
            "",
            " ",
            "'",
            "\"",
            "\\",
            "git '",
            "a=b",
            "sudo",
            "sudo sudo sudo ",
            "x --=",
            "--=",
            "git commit --message=",
            "é",
            "ls é",
            "$(",
            "a | | b",
            "docker run -p",
        ] {
            for cursor in 0..=line.len() + 2 {
                let _ = comp.complete_with(line, cursor, NOW, &mut Fs);
            }
        }
    }
}
