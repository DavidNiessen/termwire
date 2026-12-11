// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use term_intel::control;

// A `tw` request (untrusted: any process that can write the folder could have written it):
// the request file, the folder reported in the terminal's output, the command line, keys,
// durations and text it carries.
fuzz_target!(|data: &[u8]| {
    // A well-formed key (64 hex digits), built here so it does not read as a secret.
    let hex = "0123456789abcdef".repeat(4);
    let key = hex.as_str();
    let _ = control::parse_dir(&control::unescape_report(data));
    // As written by the shell: the version, the key, then one argument per line. Half the
    // inputs get the right header, so the command parser sees arbitrary arguments too.
    let request = if data.first().is_some_and(|b| b & 1 == 1) {
        let mut r = format!("tw1\n{key}\n").into_bytes();
        r.extend_from_slice(&data[1..]);
        r
    } else {
        data.to_vec()
    };
    // A link-only key: the same, with its first digit replaced by `L`.
    let link_key = format!("L{}", &key[1..]);
    let link_key = link_key.as_str();
    if let Ok((argv, _)) = control::parse_request_scoped(&request, key, link_key) {
        if let Ok(cmd) = control::parse_command(&argv) {
            let _ = (cmd.json(), cmd.waits());
        }
        for a in &argv {
            let _ = control::key_bytes(a);
            let _ = control::parse_duration(a);
            let _ = control::check_text(a);
            let _ = control::typed(a);
        }
    }
    if let Ok(s) = std::str::from_utf8(data) {
        let _ = control::valid_key(s);
    }
});
