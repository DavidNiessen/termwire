// SPDX-License-Identifier: GPL-3.0-or-later
//! Entry points for the cargo-fuzz targets in `fuzz/` (feature `fuzzing`). Not an API:
//! each function feeds untrusted bytes to crate-internal parsers and discards the result.
//! The public decoders ([`crate::sk`], [`crate::ecdsa`], [`crate::pubkey`]) are fuzzed
//! directly.

use sha2::{Digest as _, Sha256};

use crate::sk::DEFAULT_APPLICATION;

pub use crate::platform::tpm::fuzzing::tpm_response;

/// A COSE public key, as returned by an authenticator.
pub fn cose_key(data: &[u8]) {
    let _ = crate::cose::parse_cose_key(data);
}

/// `makeCredential` authenticator data. Parsed as given and with the rpIdHash of `ssh:`
/// prepended, so that the fuzzer reaches the fields after the hash check.
pub fn attested_auth_data(data: &[u8]) {
    let _ = crate::cose::parse_attested_auth_data(data, DEFAULT_APPLICATION);
    let mut auth_data = Sha256::digest(DEFAULT_APPLICATION.as_bytes()).to_vec();
    auth_data.extend_from_slice(data);
    let _ = crate::cose::parse_attested_auth_data(&auth_data, DEFAULT_APPLICATION);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_arbitrary_input() {
        for data in [
            &[][..],
            &[0xa1],
            &[0xa5, 0x01, 0x02],
            &[0xff; 80],
            &[0x41; 200],
        ] {
            cose_key(data);
            attested_auth_data(data);
        }
    }
}
