// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;
use term_intel::ports;

// The socket tables of a (possibly hostile) remote machine, read for its listening ports, and
// netstat's output on this device.
fuzz_target!(|data: &[u8]| {
    let s = String::from_utf8_lossy(data);
    let v4 = ports::listeners(&s, false);
    let v6 = ports::listeners(&s, true);
    assert!(v4.len() <= ports::MAX_PORTS && v6.len() <= ports::MAX_PORTS);
    for l in ports::netstat_bsd(&s)
        .into_iter()
        .chain(ports::netstat_windows(&s))
    {
        assert!(l.port != 0);
        assert!(l.addr.is_loopback() || l.addr.is_unspecified());
    }
    let all = ports::merge(&v4, &v6);
    assert!(all.len() <= ports::MAX_PORTS);
    assert!(all.windows(2).all(|w| w[0].port < w[1].port));
    for l in all {
        assert!(l.port != 0);
        assert!(l.addr.is_loopback() || l.addr.is_unspecified());
        let _ = l.connect_host();
    }
});
