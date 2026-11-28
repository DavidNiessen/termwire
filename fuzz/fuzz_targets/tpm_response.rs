// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use libfuzzer_sys::fuzz_target;

// TPM 2.0 responses read from the TPM device, and TPM key references read from the vault.
fuzz_target!(|data: &[u8]| {
    let Some((&flags, rest)) = data.split_first() else {
        return;
    };
    let split = rest.first().map_or(0, |&b| usize::from(b));
    hw_keys::fuzzing::tpm_response(flags, split, rest);
});
