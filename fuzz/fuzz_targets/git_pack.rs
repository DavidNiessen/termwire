// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;

// Pack files received from a (possibly hostile) Git remote, verified and indexed. With an
// odd first byte the rest is a pack body whose SHA-1 trailer the harness appends.
fuzz_target!(|data: &[u8]| {
    let Some((&selector, rest)) = data.split_first() else {
        return;
    };
    sync::fuzzing::pack(rest, selector & 1 == 1);
});
