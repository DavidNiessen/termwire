// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use term_intel::status::{MAX_RECORDS, StatusBoard, parse_status};

fuzz_target!(|data: &[u8]| {
    // As one body, then as a stream of `OSC 7501` bodies (split at newlines) on one board, so
    // replacing, clearing, eviction and inheritance are reached too.
    let _ = parse_status(data);
    let mut board = StatusBoard::new();
    for (i, body) in data.split(|&b| b == b'\n').enumerate() {
        if let Some(command) = parse_status(body) {
            board.apply(command, i as i64);
        }
        if body.first() == Some(&b'!') {
            board.prompt_started();
        }
    }
    assert!(board.len() <= MAX_RECORDS);
    for r in board.records() {
        assert!(r.msg.as_ref().is_none_or(|m| !m.chars().any(char::is_control)));
    }
    board.mark_seen();
    // Through the recorder, as terminal output.
    let mut recorder = term_intel::BlockRecorder::new();
    for chunk in data.chunks(11) {
        recorder.feed(chunk, 0);
    }
    assert!(recorder.status().len() <= MAX_RECORDS);
});
