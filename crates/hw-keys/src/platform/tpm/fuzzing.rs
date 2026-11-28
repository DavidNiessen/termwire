// SPDX-License-Identifier: GPL-3.0-or-later
//! Fuzzing entry point for TPM 2.0 response parsing (re-exported as `hw_keys::fuzzing`,
//! feature `fuzzing`). Responses come from the TPM device; key references are read back
//! from the vault.

use super::marshal::{self, MAX_RESPONSE, TPM_PT_FAMILY_INDICATOR};
use super::{StoredKey, map_response_code, parse_create, parse_create_primary, parse_load};

/// Command codes whose error mapping is exercised.
const COMMANDS: [u32; 6] = [
    marshal::TPM_CC_CREATE_PRIMARY,
    marshal::TPM_CC_CREATE,
    marshal::TPM_CC_LOAD,
    marshal::TPM_CC_SIGN,
    marshal::TPM_CC_FLUSH_CONTEXT,
    marshal::TPM_CC_GET_CAPABILITY,
];

/// `flags` selects how the response is parsed (bit 0: with sessions, bit 1: one handle);
/// `data` is used as a complete response, as the parameters of every command we send, as
/// a public area and, split at `split`, as the two blobs of a stored key. Text input is
/// also parsed as a key reference.
pub fn tpm_response(flags: u8, split: usize, data: &[u8]) {
    if data.len() > MAX_RESPONSE {
        return; // The transport rejects these before parsing.
    }
    let with_sessions = flags & 1 != 0;
    let handle_count = usize::from((flags >> 1) & 1);
    match marshal::parse_response(data, with_sessions, handle_count) {
        Ok(Ok(response)) => params(&response.handles, response.params),
        Ok(Err(rc)) => {
            for code in COMMANDS {
                let _ = map_response_code(code, rc).to_string();
            }
            let _ = rc.is_retryable();
        }
        Err(_) => {}
    }
    params(&[0x8000_0000], data);
    let _ = marshal::parse_ecc_public(data);
    let (public, private) = data.split_at(split.min(data.len()));
    let _ = StoredKey::new(public.to_vec(), private.to_vec());
    if let Ok(text) = std::str::from_utf8(data) {
        let _ = StoredKey::from_platform_ref(text);
    }
}

/// The parameters of every response we parse.
fn params(handles: &[u32], params: &[u8]) {
    let _ = marshal::parse_tpm_property(params, TPM_PT_FAMILY_INDICATOR);
    let _ = marshal::parse_ecc_curves(params);
    let _ = parse_create_primary(handles, params);
    let _ = parse_load(handles, params);
    if let Ok((private, public)) = parse_create(params) {
        let _ = StoredKey::new(public, private);
    }
    let _ = marshal::parse_ecdsa_signature(params);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_arbitrary_input() {
        let header = |tag: u16, len: u32, code: u32| {
            let mut out = tag.to_be_bytes().to_vec();
            out.extend_from_slice(&len.to_be_bytes());
            out.extend_from_slice(&code.to_be_bytes());
            out
        };
        let inputs = [
            Vec::new(),
            vec![0xff; 64],
            header(marshal::TPM_ST_NO_SESSIONS, 10, 0x922),
            header(marshal::TPM_ST_SESSIONS, 10, 0),
            header(marshal::TPM_ST_NO_SESSIONS, 10, 0x9A2),
            b"tpm2:v1:AAA:BBB".to_vec(),
            vec![0; MAX_RESPONSE + 1],
        ];
        for data in &inputs {
            for flags in 0..4 {
                for split in [0, 1, 2, 7, usize::MAX] {
                    tpm_response(flags, split, data);
                }
            }
        }
    }
}
