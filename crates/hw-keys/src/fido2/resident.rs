// SPDX-License-Identifier: GPL-3.0-or-later
//! Turning credentials listed by CTAP 2.1 credential management into SSH keys, following
//! OpenSSH's `ssh-keygen -K` (`read_rks` in `sk-usbhid.c`, `sshsk_load_resident`).

use std::fmt;

use crate::error::Result;
use crate::sk::{SkAlgorithm, SkKey, key_flags};

/// A resident (discoverable) SSH credential loaded from a security key.
#[derive(Clone, PartialEq, Eq)]
pub struct ResidentKey {
    /// The key. Its flags follow OpenSSH: touch required, resident, and verification
    /// required when the credential is protected with `credProtect` level 3.
    pub key: SkKey,
    /// The user name stored with the credential (`openssh` for `ssh-keygen` keys unless
    /// `-O user=` was given).
    pub user_name: String,
    /// The user id stored with the credential.
    pub user_id: Vec<u8>,
}

impl fmt::Debug for ResidentKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResidentKey")
            .field("key", &self.key)
            .field("user_name", &self.user_name)
            .finish_non_exhaustive()
    }
}

/// `credProtect` level "userVerificationRequired" (CTAP 2.1 §12.1).
pub(crate) const CRED_PROTECT_UV_REQUIRED: u8 = 3;

/// Whether a relying party id belongs to SSH (OpenSSH compares the prefix
/// case-insensitively).
pub(crate) fn is_ssh_application(rp_id: &str) -> bool {
    rp_id
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("ssh:"))
}

/// The OpenSSH key flags of a loaded resident key.
pub(crate) const fn resident_flags(cred_protect: u8) -> u8 {
    let mut flags = key_flags::USER_PRESENCE_REQUIRED | key_flags::RESIDENT_KEY;
    if cred_protect == CRED_PROTECT_UV_REQUIRED {
        flags |= key_flags::USER_VERIFICATION_REQUIRED;
    }
    flags
}

/// Builds a [`ResidentKey`] from one enumerated credential.
pub(crate) fn resident_key(
    rp_id: &str,
    algorithm: SkAlgorithm,
    public_key: &[u8],
    credential_id: Vec<u8>,
    user_name: &str,
    user_id: &[u8],
    cred_protect: u8,
) -> Result<ResidentKey> {
    let key = SkKey::new(
        algorithm,
        public_key,
        rp_id,
        resident_flags(cred_protect),
        credential_id,
    )?;
    Ok(ResidentKey {
        key,
        user_name: user_name.chars().take(64).collect(),
        user_id: user_id.to_vec(),
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn ssh_rp_ids() {
        for id in ["ssh:", "ssh:work", "SSH:Work", "Ssh:"] {
            assert!(is_ssh_application(id), "{id}");
        }
        for id in [
            "",
            "ssh",
            "sshx:",
            "https://example.com",
            "webauthn.io",
            "é:",
        ] {
            assert!(!is_ssh_application(id), "{id}");
        }
    }

    #[test]
    fn flags_follow_openssh() {
        assert_eq!(
            resident_flags(1),
            key_flags::USER_PRESENCE_REQUIRED | key_flags::RESIDENT_KEY
        );
        assert_eq!(resident_flags(2), resident_flags(1));
        assert_eq!(
            resident_flags(3),
            key_flags::USER_PRESENCE_REQUIRED
                | key_flags::RESIDENT_KEY
                | key_flags::USER_VERIFICATION_REQUIRED
        );
    }

    #[test]
    fn builds_keys() {
        let signing = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
        let resident = resident_key(
            "ssh:work",
            SkAlgorithm::Ed25519,
            signing.verifying_key().as_bytes(),
            vec![1, 2, 3],
            "openssh",
            &[0; 32],
            3,
        )
        .unwrap();
        assert_eq!(resident.key.application(), "ssh:work");
        assert!(resident.key.is_resident());
        assert!(resident.key.requires_user_presence());
        assert!(resident.key.requires_user_verification());
        assert_eq!(resident.key.key_handle(), &[1, 2, 3]);
        assert_eq!(resident.user_name, "openssh");
        assert!(!format!("{resident:?}").contains("[1, 2, 3]"));

        assert!(
            resident_key(
                "ssh:",
                SkAlgorithm::EcdsaP256,
                &[4; 65],
                vec![1],
                "u",
                &[],
                1
            )
            .is_err(),
            "invalid point"
        );
        assert!(
            resident_key(
                "ssh:",
                SkAlgorithm::Ed25519,
                &[0; 32],
                Vec::new(),
                "u",
                &[],
                1
            )
            .is_err(),
            "empty credential id"
        );
    }
}
