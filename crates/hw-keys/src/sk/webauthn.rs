// SPDX-License-Identifier: GPL-3.0-or-later
//! OpenSSH's WebAuthn signature variant, `webauthn-sk-ecdsa-sha2-nistp256@openssh.com`
//! ([PROTOCOL.u2f], verified by `sshd` since OpenSSH 8.4).
//!
//! A WebAuthn client (a browser, or an API that insists on building the client data
//! itself) does not let the caller choose the client data hash. The authenticator then
//! signs `authData || SHA256(clientDataJSON)`, where the client data JSON embeds the SSH
//! message as its base64url `challenge`. OpenSSH accepts such signatures for ECDSA keys
//! only, in this encoding:
//!
//! ```text
//! string  "webauthn-sk-ecdsa-sha2-nistp256@openssh.com"
//! string  ecdsa_signature   ; mpint r || mpint s
//! byte    flags
//! uint32  counter
//! string  origin            ; must not contain '"'
//! string  clientData        ; the exact JSON bytes that were hashed
//! string  extensions        ; authenticator extension data (empty unless flags & 0x80)
//! ```
//!
//! `sshd` (`webauthn_check_prepare_hash` in `ssh-ecdsa-sk.c`) requires `clientData` to
//! begin with `{"type":"webauthn.get","challenge":"<base64url(message), unpadded>",
//! "origin":"<origin>"` and ignores anything after that prefix. The signed data is
//! `SHA256(application) || flags || counter || extensions || SHA256(clientData)`.
//!
//! There is no Ed25519 equivalent: an `sk-ssh-ed25519@openssh.com` signature is only
//! valid when the client data hash is `SHA256(message)`.
//!
//! [PROTOCOL.u2f]: https://cvsweb.openbsd.org/src/usr.bin/ssh/PROTOCOL.u2f

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64URL;

use crate::error::{Error, Result};

/// SSH name of WebAuthn signatures made by `sk-ecdsa-sha2-nistp256@openssh.com` keys.
pub const WEBAUTHN_SK_ECDSA_P256_SIGNATURE: &str = "webauthn-sk-ecdsa-sha2-nistp256@openssh.com";

const PREFIX_TYPE: &str = "{\"type\":\"webauthn.get\",\"challenge\":\"";
const PREFIX_ORIGIN: &str = "\",\"origin\":\"";
const PREFIX_END: &str = "\"";

/// Maximum origin length we produce or accept (OpenSSH has no explicit limit).
const MAX_ORIGIN_LEN: usize = 255;
/// Maximum client data length we accept when decoding (generous; ours are ~100 bytes
/// plus the base64url message).
pub(crate) const MAX_CLIENT_DATA_LEN: usize = 64 * 1024;

/// The WebAuthn-specific trailer of a `webauthn-sk-ecdsa-sha2-nistp256@openssh.com`
/// signature.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebAuthnFields {
    pub(crate) origin: String,
    pub(crate) client_data: Vec<u8>,
    pub(crate) extensions: Vec<u8>,
}

impl WebAuthnFields {
    /// The origin the client data claims.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// The exact client data JSON whose SHA-256 the authenticator signed.
    pub fn client_data(&self) -> &[u8] {
        &self.client_data
    }

    /// Authenticator extension output (empty for the signatures we produce).
    pub fn extensions(&self) -> &[u8] {
        &self.extensions
    }
}

/// Whether `origin` can be embedded verbatim in client data JSON: OpenSSH only forbids
/// `"`, but a backslash or control character would need JSON escaping, after which the
/// bytes no longer match the prefix `sshd` reconstructs.
fn origin_is_embeddable(origin: &str) -> bool {
    !origin.is_empty()
        && origin.len() <= MAX_ORIGIN_LEN
        && !origin
            .chars()
            .any(|c| c == '"' || c == '\\' || c.is_control())
}

/// The prefix `sshd` requires the client data of a signature over `message` to start
/// with.
fn expected_prefix(message: &[u8], origin: &str) -> String {
    let challenge = BASE64URL.encode(message);
    let mut out = String::with_capacity(
        PREFIX_TYPE.len() + challenge.len() + PREFIX_ORIGIN.len() + origin.len() + 1,
    );
    out.push_str(PREFIX_TYPE);
    out.push_str(&challenge);
    out.push_str(PREFIX_ORIGIN);
    out.push_str(origin);
    out.push_str(PREFIX_END);
    out
}

/// Builds the W3C `CollectedClientData` JSON for an assertion over the SSH `message`,
/// byte-for-byte in the form `sshd` checks:
/// `{"type":"webauthn.get","challenge":"…","origin":"…","crossOrigin":false}`.
///
/// `origin` is normally the key's application (e.g. `ssh:`); it must not need JSON
/// escaping.
pub fn client_data_json(message: &[u8], origin: &str) -> Result<Vec<u8>> {
    if !origin_is_embeddable(origin) {
        return Err(Error::malformed(
            "WebAuthn origin",
            "must be 1-255 characters without quotes, backslashes or control characters",
        ));
    }
    let mut json = expected_prefix(message, origin);
    json.push_str(",\"crossOrigin\":false}");
    Ok(json.into_bytes())
}

/// Checks `fields` the way `sshd` does before hashing the client data: no quote in the
/// origin, no attested credential data flag, the extension-data flag consistent with the
/// extensions field, and the client data starting with the expected prefix for `message`.
pub(crate) fn check(message: &[u8], flags: u8, fields: &WebAuthnFields) -> Result<()> {
    use super::auth_data_flags::{ATTESTED_CREDENTIAL_DATA, EXTENSION_DATA};
    let flags_ok = flags & ATTESTED_CREDENTIAL_DATA == 0
        && (flags & EXTENSION_DATA == 0) == fields.extensions.is_empty();
    if fields.origin.contains('"') || !flags_ok {
        return Err(Error::InvalidSignature);
    }
    let prefix = expected_prefix(message, &fields.origin);
    if fields.client_data.starts_with(prefix.as_bytes()) {
        Ok(())
    } else {
        Err(Error::InvalidSignature)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn client_data_layout() {
        // 0xfb 0xff encodes to "-_8" in base64url (and "+/8=" in standard base64).
        let json = client_data_json(&[0xfb, 0xff], "ssh:").unwrap();
        assert_eq!(
            std::str::from_utf8(&json).unwrap(),
            r#"{"type":"webauthn.get","challenge":"-_8","origin":"ssh:","crossOrigin":false}"#
        );
    }

    #[test]
    fn client_data_is_valid_json_with_the_message_as_challenge() {
        let message = b"\x00\x00\x00\x20session-id\x32user\x00ssh-connection";
        let json = client_data_json(message, "ssh:work").unwrap();
        // A tiny structural check without a JSON dependency: four string/bool members.
        let text = std::str::from_utf8(&json).unwrap();
        assert!(text.starts_with('{') && text.ends_with('}'));
        let challenge = text
            .split("\"challenge\":\"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap();
        assert_eq!(BASE64URL.decode(challenge).unwrap(), message);
        assert!(!challenge.contains('='), "challenge must be unpadded");
    }

    #[test]
    fn rejects_origins_that_need_escaping() {
        for origin in ["", "ssh:\"x", "ssh:\\", "ssh:\n", &"a".repeat(256)] {
            assert!(client_data_json(b"m", origin).is_err(), "{origin:?}");
        }
        assert!(client_data_json(b"m", "ssh:é").is_ok());
    }

    #[test]
    fn check_matches_sshd_rules() {
        let message = b"data to sign";
        let fields = WebAuthnFields {
            origin: "ssh:".into(),
            client_data: client_data_json(message, "ssh:").unwrap(),
            extensions: Vec::new(),
        };
        check(message, 0x01, &fields).unwrap();
        // Wrong message.
        assert!(check(b"other", 0x01, &fields).is_err());
        // AD flag set.
        assert!(check(message, 0x41, &fields).is_err());
        // ED flag without extensions, and extensions without ED flag.
        assert!(check(message, 0x81, &fields).is_err());
        let with_ext = WebAuthnFields {
            extensions: vec![0xa0],
            ..fields.clone()
        };
        assert!(check(message, 0x01, &with_ext).is_err());
        check(message, 0x81, &with_ext).unwrap();
        // Extra members after the prefix (as browsers add) are fine.
        let mut browser = fields.clone();
        browser.client_data = format!(
            "{},\"crossOrigin\":false,\"other_keys_can_be_added_here\":\"x\"}}",
            expected_prefix(message, "ssh:")
        )
        .into_bytes();
        check(message, 0x01, &browser).unwrap();
        // Members in another order do not match sshd's fixed prefix.
        let mut reordered = fields.clone();
        reordered.client_data =
            br#"{"challenge":"ZGF0YSB0byBzaWdu","type":"webauthn.get","origin":"ssh:"}"#.to_vec();
        assert!(check(message, 0x01, &reordered).is_err());
        // A quote in the origin is rejected even if the prefix matches.
        let quoted = WebAuthnFields {
            origin: "a\"b".into(),
            client_data: expected_prefix(message, "a\"b").into_bytes(),
            extensions: Vec::new(),
        };
        assert!(check(message, 0x01, &quoted).is_err());
    }
}
