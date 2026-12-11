// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use term_intel::resume::{ResumeTracker, mac};

const TOKEN: &str = "fuzzfuzzfuzzfuzzfuzzfuzzfuzzfuzz";
const NOW: u64 = 1_800_000_000;

fuzz_target!(|data: &[u8]| {
    let mut t = ResumeTracker::new(TOKEN).expect("valid token");
    // As raw terminal output, in chunks, through the scanner the app uses.
    let mut scanner = term_intel::vt::VtScanner::new();
    for chunk in data.chunks(11) {
        scanner.feed(chunk, |ev| {
            if let term_intel::vt::VtEvent::Osc(p) = ev {
                let _ = t.feed_osc(p, NOW);
            }
        });
    }
    // As a report body with a correct mac, so everything past the mac check is reached too.
    let mut body = data.to_vec();
    let m = mac(&body, TOKEN);
    body.extend_from_slice(b":mac=");
    body.extend_from_slice(m.as_bytes());
    let _ = t.report(&body, NOW);
    assert!(t.records().len() <= term_intel::resume::MAX_RECORDS);
    for r in t.records() {
        assert!(!r.argv.is_empty() && r.argv.len() <= term_intel::resume::MAX_ARGV);
    }
    let _ = t.choose(|a, b| a < b);
});
