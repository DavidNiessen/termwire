// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use std::sync::LazyLock;

use libfuzzer_sys::fuzz_target;

use hw_keys::ecdsa::EcdsaP256Signature;
use hw_keys::sk::{SkAlgorithm, SkKey, SkSignature, signed_data};
use hw_keys::{fuzzing as f, pubkey, ssh_key};

// Authenticator output (COSE keys, authenticator data, DER signatures), sk-* / webauthn-sk
// signature blobs from SSH peers, and security key files and public keys read from disk.

/// RFC 8032 test vector 1 public key.
const ED25519: [u8; 32] = [
    0xd7, 0x5a, 0x98, 0x01, 0x82, 0xb1, 0x0a, 0xb7, 0xd5, 0x4b, 0xfe, 0xd3, 0xc9, 0x64, 0x07, 0x3a,
    0x0e, 0xe1, 0x72, 0xf3, 0xda, 0xa6, 0x23, 0x25, 0xaf, 0x02, 0x1a, 0x68, 0xf7, 0x07, 0x51, 0x1a,
];
/// The P-256 base point, compressed.
const P256: [u8; 33] = [
    0x03, 0x6b, 0x17, 0xd1, 0xf2, 0xe1, 0x2c, 0x42, 0x47, 0xf8, 0xbc, 0xe6, 0xe5, 0x63, 0xa4, 0x40,
    0xf2, 0x77, 0x03, 0x7d, 0x81, 0x2d, 0xeb, 0x33, 0xa0, 0xf4, 0xa1, 0x39, 0x45, 0xd8, 0x98, 0xc2,
    0x96,
];

static KEYS: LazyLock<[SkKey; 2]> = LazyLock::new(|| {
    let key = |algorithm, public: &[u8]| {
        SkKey::new(algorithm, public, "ssh:", 0x01, vec![1, 2, 3]).expect("valid test key")
    };
    [
        key(SkAlgorithm::Ed25519, &ED25519),
        key(SkAlgorithm::EcdsaP256, &P256),
    ]
});

/// Splits `data` at a position taken from its first byte.
fn split(data: &[u8]) -> (&[u8], &[u8]) {
    let Some((&at, rest)) = data.split_first() else {
        return (&[], &[]);
    };
    rest.split_at(usize::from(at).min(rest.len()))
}

fuzz_target!(|data: &[u8]| {
    let Some((&selector, rest)) = data.split_first() else {
        return;
    };
    match selector % 7 {
        0 => f::cose_key(rest),
        1 => f::attested_auth_data(rest),
        2 => {
            // sk-* and webauthn-sk-* signature blobs, as an SSH server receives them.
            if let Ok(sig) = SkSignature::decode(rest) {
                assert_eq!(SkSignature::decode(&sig.encode()).ok(), Some(sig.clone()));
                let _ = sig.to_ssh_key_signature();
            }
            let (message, signature) = split(rest);
            for key in KEYS.iter() {
                let _ = key.verify(message, signature);
            }
        }
        3 => {
            // getAssertion output: authenticator data and signature (and, for WebAuthn, the
            // client data the platform built). `rest[..5]` are the flags and counter after
            // a matching rpIdHash; the whole input is also tried as authenticator data.
            let (head, tail) = rest.split_at(rest.len().min(5));
            let mut fields = [0u8; 5];
            fields[..head.len()].copy_from_slice(head);
            let counter = u32::from_be_bytes([fields[1], fields[2], fields[3], fields[4]]);
            let signed = signed_data("ssh:", fields[0], counter, b"");
            let (signature, client_data) = split(tail);
            let origin = String::from_utf8_lossy(&client_data[..client_data.len().min(16)]);
            for key in KEYS.iter() {
                for auth_data in [&signed[..37], rest] {
                    let _ = SkSignature::from_assertion(key, auth_data, signature);
                    let _ = SkSignature::from_webauthn_assertion(
                        key,
                        auth_data,
                        signature,
                        &origin,
                        client_data,
                    );
                }
            }
        }
        4 => {
            // OpenSSH private key files holding a security key.
            let text = String::from_utf8_lossy(rest);
            if let Ok((key, comment)) = SkKey::from_openssh_private_key(&text) {
                let again = key.to_openssh_private_key(&comment).expect("serializable");
                assert_eq!(
                    SkKey::from_openssh_private_key(&again).ok(),
                    Some((key, comment))
                );
            }
        }
        5 => {
            // ECDSA signatures in the encodings authenticators and key stores return.
            for sig in [
                EcdsaP256Signature::from_der(rest),
                EcdsaP256Signature::from_p1363(rest),
                EcdsaP256Signature::from_ssh_blob(rest),
            ]
            .into_iter()
            .flatten()
            {
                assert_eq!(
                    EcdsaP256Signature::from_ssh_blob(&sig.to_ssh_blob()).ok(),
                    Some(sig)
                );
            }
        }
        _ => {
            // Public keys returned by key stores, and sk-* public keys from the vault.
            let _ = pubkey::ecdsa_p256_public_key(rest);
            let _ = pubkey::rsa_public_key_from_bcrypt_blob(rest);
            if let Ok(public) = ssh_key::PublicKey::from_bytes(rest) {
                let _ = SkKey::from_public_key(&public, 0x01, vec![1]);
            }
        }
    }
});
