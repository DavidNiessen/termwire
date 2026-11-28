// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;

use sync::fuzzing as f;

// Git smart protocol responses from a (possibly hostile) remote server: pkt-lines, the ref
// advertisement, side-band data, fetch negotiation and push reports; plus the remote URL.
fuzz_target!(|data: &[u8]| {
    let Some((&selector, rest)) = data.split_first() else {
        return;
    };
    match selector % 8 {
        0 => f::pkt_lines(rest),
        1 => f::advertisement(rest),
        2 => f::sideband(rest, false),
        3 => f::sideband(rest, true),
        4 => f::raw_pack(rest),
        5 => f::push_report(rest, false),
        6 => f::push_report(rest, true),
        _ => f::ssh_remote(&String::from_utf8_lossy(rest)),
    }
});
