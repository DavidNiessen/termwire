// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;

use sync::fuzzing as f;

// Device pairing over the local network: the pasted/scanned pairing text, handshake frames,
// raw bytes from a hostile peer as read by either side, and the decrypted messages an
// authenticated but hostile offering device could send.
fuzz_target!(|data: &[u8]| {
    let Some((&selector, rest)) = data.split_first() else {
        return;
    };
    match selector % 4 {
        0 => f::pairing_payload(rest),
        1 => f::pairing_handshake(rest),
        2 => f::pairing_streams(rest),
        _ => f::pairing_messages(rest),
    }
});
