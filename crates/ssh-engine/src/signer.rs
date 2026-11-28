// SPDX-License-Identifier: GPL-3.0-or-later
//! Signing with in-memory keys and app-provided external signers, shared by user
//! authentication and the forwarded agent.

use crate::options::{ExternalSigner, SignerError};
use russh::keys::agent::AgentIdentity;
use russh::keys::ssh_encoding::Encode;
use russh::keys::ssh_key::private::KeypairData;
use russh::keys::ssh_key::{Certificate, HashAlg, PrivateKey, PublicKey, Signature};
use std::fmt;
use std::sync::Arc;

/// A key that can sign: either decoded in memory or held by the app.
#[derive(Clone)]
pub(crate) enum SigningKey {
    Local(Arc<PrivateKey>),
    External(Arc<dyn ExternalSigner>),
}

impl fmt::Debug for SigningKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Local(k) => write!(f, "Local({})", k.algorithm()),
            Self::External(s) => write!(f, "External({})", s.public_key().algorithm()),
        }
    }
}

impl SigningKey {
    pub(crate) fn public_key(&self) -> PublicKey {
        match self {
            Self::Local(k) => k.public_key().clone(),
            Self::External(s) => s.public_key(),
        }
    }

    pub(crate) fn comment(&self) -> String {
        match self {
            Self::Local(k) => k.comment().to_string(),
            Self::External(s) => s.label(),
        }
    }

    /// Produces an SSH signature blob (`string alg || string sig`).
    pub(crate) async fn sign_blob(
        &self,
        data: &[u8],
        hash: Option<HashAlg>,
    ) -> Result<Vec<u8>, SignerError> {
        match self {
            Self::Local(k) => sign_local(k, data, hash),
            Self::External(s) => s.sign(data, hash).await,
        }
    }
}

fn sign_local(
    key: &PrivateKey,
    data: &[u8],
    hash: Option<HashAlg>,
) -> Result<Vec<u8>, SignerError> {
    use russh::keys::signature::Signer as _;
    let sig: Signature = match key.key_data() {
        KeypairData::Rsa(rsa) => (rsa, hash).try_sign(data),
        other => other.try_sign(data),
    }
    .map_err(|e| SignerError(e.to_string()))?;
    sig.encode_vec().map_err(|e| SignerError(e.to_string()))
}

/// Adapter implementing russh's [`russh::Signer`] for user authentication.
///
/// russh expects the data to sign followed by the length-prefixed signature blob.
pub(crate) struct AuthSigner(pub SigningKey);

impl russh::Signer for AuthSigner {
    type Error = SignerFailure;

    fn auth_sign(
        &mut self,
        _key: &AgentIdentity,
        hash_alg: Option<HashAlg>,
        to_sign: Vec<u8>,
    ) -> impl Future<Output = Result<Vec<u8>, Self::Error>> + Send {
        let key = self.0.clone();
        async move {
            let blob = key
                .sign_blob(&to_sign, hash_alg)
                .await
                .map_err(SignerFailure::Signer)?;
            let mut out = to_sign;
            blob.encode(&mut out)
                .map_err(|e| SignerFailure::Signer(SignerError(e.to_string())))?;
            Ok(out)
        }
    }
}

/// Error type of [`AuthSigner`].
#[derive(Debug, thiserror::Error)]
pub(crate) enum SignerFailure {
    #[error("signing failed: {0}")]
    Signer(SignerError),
    #[error("session closed")]
    Send,
}

impl From<russh::SendError> for SignerFailure {
    fn from(_: russh::SendError) -> Self {
        Self::Send
    }
}

/// An identity served by the forwarded agent.
#[derive(Clone, Debug)]
pub(crate) struct AgentKey {
    pub key: SigningKey,
    pub certificate: Option<Certificate>,
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use russh::Signer as _;

    /// A security key public key (`id_sk_ecdsa_p256_2.pub` from the ssh-key test suite).
    const SK_ECDSA_PUB: &str = "sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBNdo6XfhTK080uz5UbGyOcNMo+R3nPXMBxurwH2M1bDtQYbDT6qBE7EdQGkcy/EJDXbzT0KlU9rROjcX+JsgtGAAAAAEc3NoOg==";

    struct FixedSigner(Vec<u8>);

    #[async_trait]
    impl ExternalSigner for FixedSigner {
        fn public_key(&self) -> PublicKey {
            PublicKey::from_openssh(SK_ECDSA_PUB).unwrap()
        }

        async fn sign(&self, _data: &[u8], _hash: Option<HashAlg>) -> Result<Vec<u8>, SignerError> {
            Ok(self.0.clone())
        }
    }

    fn string(out: &mut Vec<u8>, bytes: &[u8]) {
        out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
        out.extend_from_slice(bytes);
    }

    /// Security key signatures (including OpenSSH's WebAuthn variant, whose algorithm
    /// name differs from the key's and which carries extra fields) are passed to the
    /// server byte-for-byte: the engine only length-prefixes the blob.
    #[tokio::test]
    async fn external_signatures_are_passed_through_unchanged() {
        let mut webauthn = Vec::new();
        string(
            &mut webauthn,
            b"webauthn-sk-ecdsa-sha2-nistp256@openssh.com",
        );
        string(&mut webauthn, &[0x11; 72]);
        webauthn.push(0x01);
        webauthn.extend_from_slice(&7u32.to_be_bytes());
        string(&mut webauthn, b"ssh:");
        string(
            &mut webauthn,
            br#"{"type":"webauthn.get","challenge":"AA","origin":"ssh:"}"#,
        );
        string(&mut webauthn, b"");

        let key = SigningKey::External(Arc::new(FixedSigner(webauthn.clone())));
        let identity = AgentIdentity::PublicKey {
            key: key.public_key(),
            comment: String::new(),
        };
        let to_sign = b"session-id and userauth request".to_vec();
        let out = AuthSigner(key)
            .auth_sign(&identity, None, to_sign.clone())
            .await
            .unwrap();
        let mut expected = to_sign;
        string(&mut expected, &webauthn);
        assert_eq!(out, expected);
    }
}
