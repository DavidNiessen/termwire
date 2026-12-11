// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use session_host::proto::Decoder;

fuzz_target!(|data: &[u8]| {
    // As the wire: frames split anywhere, until the first error.
    let mut decoder = Decoder::new();
    for chunk in data.chunks(7) {
        decoder.push(chunk);
        loop {
            match decoder.next_message() {
                Ok(Some(msg)) => {
                    // What decodes encodes to the same message.
                    let mut d = Decoder::new();
                    d.push(&msg.encode());
                    assert_eq!(d.next_message().ok().flatten().as_ref(), Some(&msg));
                }
                Ok(None) => break,
                Err(_) => return,
            }
        }
    }
});
