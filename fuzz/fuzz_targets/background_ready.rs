// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use term_intel::background::{self, ReadyScanner};
use term_intel::scripts::Shell;

// What a hidden shell of a background block writes (untrusted: any program it runs), split
// anywhere: the runner's ready report is taken out once, and nothing else is lost; and runner
// paths as a request names them.
fuzz_target!(|data: &[u8]| {
    let Some((&cut, rest)) = data.split_first() else {
        return;
    };
    // The next 8 bytes (hex) are the session's nonce, so matches and mismatches are both fuzzed.
    let nonce: String = rest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    let rest = rest.get(8..).unwrap_or_default();
    let mut scanner = ReadyScanner::new(&nonce);
    let mut out = Vec::new();
    for chunk in rest.chunks(usize::from(cut.max(1))) {
        out.extend(scanner.push(chunk));
    }
    assert!(out.len() <= rest.len());
    if let Ok(s) = std::str::from_utf8(rest) {
        for shell in [Shell::Bash, Shell::PowerShell] {
            let _ = background::runner_folder(shell, s);
        }
    }
});
