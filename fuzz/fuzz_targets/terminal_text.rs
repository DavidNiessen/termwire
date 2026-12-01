// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let s = String::from_utf8_lossy(data);
    // Secret masking: text in which nothing was found comes back unchanged, and masking what
    // was already masked changes nothing.
    let (masked, count) = term_intel::redact::redact_counted(&s);
    if count == 0 {
        assert_eq!(masked, s);
    }
    assert_eq!(term_intel::redact::redact(&masked), masked);
    let _ = term_intel::password_prompt::is_password_prompt(&s);
    // Host vitals read from /proc files of a remote machine.
    let _ = term_intel::vitals::load_1m(&s);
    let _ = term_intel::vitals::memory(&s);
    let _ = term_intel::vitals::cpu_times(&s);
    let _ = term_intel::vitals::cpu_count(&s);
    let _ = term_intel::vitals::uptime(&s);
});
