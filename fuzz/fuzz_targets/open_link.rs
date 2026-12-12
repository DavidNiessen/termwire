// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use term_intel::link;

// A link for `tw open URL` or `$BROWSER` (untrusted: a program on a server chose it). Whatever
// is taken must be what the browser gets: ASCII, without spaces or controls, within the limit.
fuzz_target!(|data: &[u8]| {
    let Ok(s) = std::str::from_utf8(data) else {
        return;
    };
    let _ = link::looks_like_link(s);
    if let Ok(l) = link::parse_link(s) {
        assert!(l.url.len() <= link::MAX_LINK_BYTES);
        assert!(l.url.bytes().all(|b| b.is_ascii_graphic()));
        assert!(matches!(l.scheme, "http" | "https" | "mailto"));
        assert!(l.url.starts_with(l.scheme));
        // Taken again, it is the same link.
        assert_eq!(link::parse_link(&l.url).map(|again| again.url), Ok(l.url));
    }
});
