// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use session_host::screen::Screen;

const TOKEN: &str = "fuzzfuzzfuzzfuzzfuzzfuzzfuzzfuzz";

fuzz_target!(|data: &[u8]| {
    // A program's output (untrusted), in chunks, as the host keeps it.
    let mut s = Screen::new(40, 12, "abc", Some(TOKEN));
    for chunk in data.chunks(13) {
        let _ = s.feed(chunk, 1_800_000_000);
        assert!(s.take_answers().len() <= 64);
    }
    let _ = s.resume_changed(|a, b| a < b);
    assert!(s.title().is_none_or(|t| t.chars().count() <= 256));
    // Drawn again in a new terminal of the same size: the same rows.
    let snap = s.snapshot();
    let mut again = Screen::new(40, 12, "", None);
    let _ = again.feed(&snap, 0);
    assert_eq!(again.size(), s.size());
    assert_eq!(again.full_screen(), s.full_screen());
});
