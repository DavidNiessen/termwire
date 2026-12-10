// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use container_engine::files::parse as p;
use libfuzzer_sys::fuzz_target;

// What the file scripts print in a (possibly hostile) container.
fuzz_target!(|data: &[u8]| {
    if let Ok(listed) = p::listing(data, 10_000) {
        for l in listed {
            let _ = sftp_engine::path::validate_name(&l.name);
            let _ = l.stat.kind();
        }
    }
    let _ = p::stat_line(&String::from_utf8_lossy(data));
    let _ = p::df(data);
});
