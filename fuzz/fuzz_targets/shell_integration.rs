// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    // The first 16 bytes (hex) are the session's nonce, so matches and mismatches are both fuzzed.
    let nonce: String = data.iter().take(16).map(|b| format!("{b:02x}")).collect();
    let mut p = term_intel::shell::ShellIntegrationParser::with_nonce(&nonce);
    for chunk in data.chunks(7) {
        let _ = p.feed(chunk);
    }
    if let Ok(s) = std::str::from_utf8(data) {
        let _ = term_intel::risk::assess_risk(s);
        let _ = term_intel::tokenize::tokenize(s);
    }
});
