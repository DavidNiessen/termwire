// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use session_host::screen::Screen;

fuzz_target!(|data: &[u8]| {
    // The nonce and resume token come from the input (no fixed values): the fuzzer can match
    // the nonce.
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    let (nonce, data) = data.split_at(data.len().min(4));
    let (token, data) = data.split_at(data.len().min(16));
    let (nonce, token) = (hex(nonce), hex(token));
    // A program's output (untrusted), in chunks, as the host keeps it.
    let mut s = Screen::new(40, 12, Some(&nonce), Some(&token));
    for chunk in data.chunks(13) {
        let _ = s.feed(chunk, 1_800_000_000);
        assert!(s.take_answers().len() <= 64);
    }
    let _ = s.resume_changed(|a, b| a < b);
    assert!(s.title().is_none_or(|t| t.chars().count() <= 256));
    // Drawn again in a new terminal of the same size: the same rows.
    let snap = s.snapshot();
    let mut again = Screen::new(40, 12, None, None);
    let _ = again.feed(&snap, 0);
    assert_eq!(again.size(), s.size());
    assert_eq!(again.full_screen(), s.full_screen());
});
