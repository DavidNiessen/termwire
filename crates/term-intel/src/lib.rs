// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal intelligence for Termwire: deterministic, offline, no AI.
//!
//! * [`shell`]: sans-IO parser for shell integration escape sequences (OSC 7, 133, 633, 1337,
//!   9;4, 7501) and heuristic password prompt detection.
//! * [`status`]: program status reports (`OSC 7501`) and the per-terminal board of records
//!   they build, with `OSC 9;4` progress mapped onto it.
//! * [`scripts`]: small opt-in bash / zsh / fish snippets that make a remote shell emit those
//!   sequences.
//! * [`history`]: bash / zsh / fish history import and a frecency-ranked [`HistoryIndex`].
//! * [`blocks`]: the output stream split into commands with their output and exit status.
//! * [`control`]: `tw` requests to control terminals (`tw run`, `send`, `capture`, …), checked
//!   against the session's key.
//! * [`link`]: links `tw open URL` and `$BROWSER` ask to open in the browser, checked and
//!   normalised (`http`, `https` and `mailto` only, international host names in punycode).
//! * [`complete`]: the [`Completer`] (history, snippets, command specs, commands found on
//!   the machine, environment variables and paths).
//! * [`generators`]: argument values (git branches, npm scripts, make targets, users, SSH
//!   hosts, services, …) parsed from small files the app reads over the local disk or SFTP.
//! * [`spec`]: the command spec model. The built-in specs for about 300 common commands are in
//!   `specs/commands.json`; JSON cannot carry an SPDX header, so note that this file is part
//!   of this crate and licensed GPL-3.0-or-later like the rest of it. About 280 more tools are
//!   in `specs/fig.json`, generated from Fig's autocomplete specs (MIT, see `REUSE.toml`).
//! * [`risk`]: deterministic [`assess_risk`] rating of command lines.
//! * [`tokenize`]: quote-aware shell tokenizer used by completion and risk rating.
//! * [`vt`]: incremental VT escape scanner and ANSI stripper.
//! * [`resume`]: program resume records (`OSC 7577`), checked against a per-terminal token.
//!
//! All parsers are incremental where it matters, robust to arbitrary input splits, never
//! panic on untrusted input and use bounded memory.

#![forbid(unsafe_code)]

pub mod background;
pub mod blocks;

/// A shell-integration nonce for a test, random per run (not a hard-coded value).
#[cfg(test)]
pub(crate) fn test_nonce() -> &'static str {
    use std::hash::BuildHasher as _;
    static NONCE: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        let seed = std::collections::hash_map::RandomState::new();
        format!("{:016x}{:016x}", seed.hash_one(0u8), seed.hash_one(1u8))
    });
    &NONCE
}
pub mod complete;
pub mod control;
pub mod generators;
pub mod history;
pub mod link;
pub mod listing;
pub mod password_prompt;
pub mod ports;
pub mod redact;
pub mod resume;
pub mod risk;
pub mod scripts;
pub mod shell;
pub mod spec;
pub mod status;
pub mod tokenize;
pub mod vitals;
pub mod vt;

pub use blocks::{Block, BlockRecorder, Notice};
pub use complete::{
    Completer, Completion, KnownCommand, KnownCommandSet, NeedsPaths, PathEntry, PathProvider,
    Suggestion, SuggestionKind,
};
pub use history::{HistoryEntry, HistoryFormat, HistoryIndex, HistoryItem};
pub use risk::{Risk, RiskLevel, assess_risk};
pub use shell::{ProgressState, ShellEvent, ShellIntegrationParser, is_password_prompt};
pub use spec::{ArgKind, CommandSpec, SpecSet};
pub use status::{
    BlockedKind, ProgramState, StatusBoard, StatusCommand, StatusRecord, StatusReport,
};
pub use tokenize::Dialect;
pub use vt::{AnsiStripper, VtEvent, VtScanner, strip_ansi};
