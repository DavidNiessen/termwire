// SPDX-License-Identifier: GPL-3.0-or-later
//! Windows Hello keys through `Windows.Security.Credentials.KeyCredentialManager` (WinRT,
//! safe bindings from the `windows` crate; no `unsafe` here).
//!
//! `KeyCredentialManager` creates an RSA-2048 key in the Microsoft Passport key storage
//! provider, which is TPM-backed when a TPM is present (software otherwise, decided by
//! the OS and Hello policy). Every `RequestSignAsync` shows the Windows Hello prompt
//! (face, fingerprint or Hello PIN) and returns an RSASSA-PKCS1-v1_5 / SHA-256 signature,
//! which we encode as `rsa-sha2-256`. The key's public half is retrieved as a
//! `BCRYPT_RSAPUBLIC_BLOB`.
//!
//! [`AccessPolicy`] cannot be expressed here: Windows Hello decides which gestures are
//! accepted. The `platform_ref` is the credential name.
//!
//! Desktop apps: the Hello dialog is owned by the system and may open behind the app
//! window; the app should bring itself to the foreground before calling `sign`.

use windows::Security::Credentials::{
    KeyCredential, KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus,
};
use windows::Security::Cryptography::Core::{
    AsymmetricAlgorithmNames, AsymmetricKeyAlgorithmProvider, CryptographicEngine,
    CryptographicPublicKeyBlobType,
};
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Storage::Streams::IBuffer;
use windows::core::{Array, HSTRING};

use ssh_key::PublicKey;

use super::{AccessPolicy, PlatformKeyBackend, PlatformKeyInfo, PlatformSignature, sanitize_label};
use crate::error::{Error, Result, fill_random};
use crate::pubkey::rsa_public_key_from_bcrypt_blob;
use crate::task::blocking;

/// Windows Hello backend.
#[derive(Debug, Default, Clone, Copy)]
pub struct WindowsHelloBackend {
    _private: (),
}

impl WindowsHelloBackend {
    /// Creates the backend.
    pub const fn new() -> Self {
        Self { _private: () }
    }
}

fn win_error(error: &windows::core::Error, context: &str) -> Error {
    Error::Platform(format!(
        "{context} failed (HRESULT {:#010x})",
        error.code().0
    ))
}

fn map_status(status: KeyCredentialStatus) -> Result<()> {
    match status {
        KeyCredentialStatus::Success => Ok(()),
        KeyCredentialStatus::UserCanceled | KeyCredentialStatus::UserPrefersPassword => {
            Err(Error::Cancelled)
        }
        KeyCredentialStatus::NotFound => Err(Error::KeyNotFound),
        KeyCredentialStatus::CredentialAlreadyExists => Err(Error::AlreadyExists),
        KeyCredentialStatus::SecurityDeviceLocked => Err(Error::Platform(
            "the security device is locked; unlock Windows Hello and retry".to_owned(),
        )),
        _ => Err(Error::Platform(
            "Windows Hello reported an unknown error".to_owned(),
        )),
    }
}

fn buffer_to_vec(buffer: &IBuffer) -> Result<Vec<u8>> {
    let mut out = Array::<u8>::new();
    CryptographicBuffer::CopyToByteArray(buffer, &mut out)
        .map_err(|e| win_error(&e, "reading a buffer"))?;
    Ok(out.to_vec())
}

fn public_key_of(credential: &KeyCredential) -> Result<PublicKey> {
    let buffer = credential
        .RetrievePublicKeyWithBlobType(CryptographicPublicKeyBlobType::BCryptPublicKey)
        .map_err(|e| win_error(&e, "retrieving the public key"))?;
    rsa_public_key_from_bcrypt_blob(&buffer_to_vec(&buffer)?)
}

fn open(name: &str) -> Result<KeyCredential> {
    let result = KeyCredentialManager::OpenAsync(&HSTRING::from(name))
        .and_then(|op| op.join())
        .map_err(|e| win_error(&e, "opening the credential"))?;
    map_status(
        result
            .Status()
            .map_err(|e| win_error(&e, "opening the credential"))?,
    )?;
    result
        .Credential()
        .map_err(|e| win_error(&e, "opening the credential"))
}

fn is_supported() -> bool {
    KeyCredentialManager::IsSupportedAsync()
        .and_then(|op| op.join())
        .unwrap_or(false)
}

fn create_blocking(label: &str) -> Result<PlatformKeyInfo> {
    if !is_supported() {
        return Err(Error::Unsupported(
            "Windows Hello is not set up on this device",
        ));
    }
    let mut suffix = [0u8; 8];
    fill_random(&mut suffix)?;
    let name = format!("termwire {} {}", sanitize_label(label), hex::encode(suffix));
    let result = KeyCredentialManager::RequestCreateAsync(
        &HSTRING::from(name.as_str()),
        KeyCredentialCreationOption::FailIfExists,
    )
    .and_then(|op| op.join())
    .map_err(|e| win_error(&e, "creating the credential"))?;
    map_status(
        result
            .Status()
            .map_err(|e| win_error(&e, "creating the credential"))?,
    )?;
    let credential = result
        .Credential()
        .map_err(|e| win_error(&e, "creating the credential"))?;
    Ok(PlatformKeyInfo {
        public_key: public_key_of(&credential)?,
        platform_ref: name,
    })
}

fn sign_blocking(name: &str, data: &[u8]) -> Result<PlatformSignature> {
    let credential = open(name)?;
    let buffer =
        CryptographicBuffer::CreateFromByteArray(data).map_err(|e| win_error(&e, "signing"))?;
    let result = credential
        .RequestSignAsync(&buffer)
        .and_then(|op| op.join())
        .map_err(|e| win_error(&e, "signing"))?;
    map_status(result.Status().map_err(|e| win_error(&e, "signing"))?)?;
    let signature = result.Result().map_err(|e| win_error(&e, "signing"))?;
    Ok(PlatformSignature::RsaPkcs1Sha256(buffer_to_vec(
        &signature,
    )?))
}

/// Verifies an RSASSA-PKCS1-v1_5 / SHA-256 signature over `data` against a
/// `BCRYPT_RSAPUBLIC_BLOB`, with Windows CNG (no RSA code of our own).
pub(crate) fn verify_rsa_pkcs1_sha256(
    public_blob: &[u8],
    data: &[u8],
    signature: &[u8],
) -> Result<()> {
    let provider = AsymmetricKeyAlgorithmProvider::OpenAlgorithm(
        &AsymmetricAlgorithmNames::RsaSignPkcs1Sha256().map_err(|e| win_error(&e, "verifying"))?,
    )
    .map_err(|e| win_error(&e, "verifying"))?;
    let key = provider
        .ImportPublicKeyWithBlobType(
            &CryptographicBuffer::CreateFromByteArray(public_blob)
                .map_err(|e| win_error(&e, "verifying"))?,
            CryptographicPublicKeyBlobType::BCryptPublicKey,
        )
        .map_err(|_| Error::malformed("BCRYPT_RSAPUBLIC_BLOB", "rejected by Windows"))?;
    let ok = CryptographicEngine::VerifySignature(
        &key,
        &CryptographicBuffer::CreateFromByteArray(data).map_err(|e| win_error(&e, "verifying"))?,
        &CryptographicBuffer::CreateFromByteArray(signature)
            .map_err(|e| win_error(&e, "verifying"))?,
    )
    .unwrap_or(false);
    if ok {
        Ok(())
    } else {
        Err(Error::InvalidSignature)
    }
}

/// A Windows Hello key created to unlock a vault (see [`WindowsHelloBackend::create_unlock_key`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelloUnlockKey {
    /// The `KeyCredentialManager` credential name.
    pub name: String,
    /// The key's `BCRYPT_RSAPUBLIC_BLOB`, used to verify every signature.
    pub public_blob: Vec<u8>,
}

impl WindowsHelloBackend {
    /// Creates a Windows Hello key used only to unlock a vault (shows the Hello prompt).
    ///
    /// The vault's wrapping key is derived from this key's RSASSA-PKCS1-v1_5 signature over
    /// a fixed random challenge (see [`Self::sign_unlock_challenge`]). PKCS#1 v1.5 signatures
    /// are deterministic, so the same challenge always yields the same signature, and only
    /// the TPM-held private key, released by a Hello gesture, can produce it.
    pub async fn create_unlock_key(&self, label: &str) -> Result<HelloUnlockKey> {
        let label = format!("vault unlock {}", sanitize_label(label));
        blocking(move || {
            let info = create_blocking(&label)?;
            let credential = open(&info.platform_ref)?;
            let buffer = credential
                .RetrievePublicKeyWithBlobType(CryptographicPublicKeyBlobType::BCryptPublicKey)
                .map_err(|e| win_error(&e, "retrieving the public key"))?;
            Ok(HelloUnlockKey {
                name: info.platform_ref,
                public_blob: buffer_to_vec(&buffer)?,
            })
        })
        .await
    }

    /// Signs `challenge` with the unlock key `name` (shows the Hello prompt) and returns the
    /// raw signature after verifying it against `public_blob`, the public key recorded when
    /// the key was created. Fails with [`Error::InvalidSignature`] if Windows returns
    /// anything else (a different key under the same name, a non-PKCS#1 signature).
    pub async fn sign_unlock_challenge(
        &self,
        name: &str,
        challenge: &[u8],
        public_blob: &[u8],
    ) -> Result<zeroize::Zeroizing<Vec<u8>>> {
        let name = name.to_owned();
        let challenge = challenge.to_vec();
        let public_blob = public_blob.to_vec();
        blocking(move || {
            let PlatformSignature::RsaPkcs1Sha256(signature) = sign_blocking(&name, &challenge)?
            else {
                return Err(Error::InvalidSignature);
            };
            let signature = zeroize::Zeroizing::new(signature);
            verify_rsa_pkcs1_sha256(&public_blob, &challenge, &signature)?;
            Ok(signature)
        })
        .await
    }

    /// Deletes an unlock key; a missing key is not an error.
    pub async fn delete_unlock_key(&self, name: &str) -> Result<()> {
        match PlatformKeyBackend::delete(self, name).await {
            Ok(()) | Err(Error::KeyNotFound) => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// Whether Windows Hello is set up for this user.
    pub async fn is_set_up(&self) -> bool {
        blocking(|| Ok(is_supported())).await.unwrap_or(false)
    }
}

#[async_trait::async_trait]
impl PlatformKeyBackend for WindowsHelloBackend {
    fn name(&self) -> &'static str {
        "Windows Hello"
    }

    async fn is_available(&self) -> bool {
        blocking(|| Ok(is_supported())).await.unwrap_or(false)
    }

    async fn create(&self, label: &str, _policy: AccessPolicy) -> Result<PlatformKeyInfo> {
        let label = label.to_owned();
        blocking(move || create_blocking(&label)).await
    }

    async fn sign(&self, platform_ref: &str, data: &[u8]) -> Result<PlatformSignature> {
        let name = platform_ref.to_owned();
        let data = data.to_vec();
        blocking(move || sign_blocking(&name, &data)).await
    }

    async fn delete(&self, platform_ref: &str) -> Result<()> {
        let name = platform_ref.to_owned();
        blocking(move || {
            // Fail with `KeyNotFound` rather than silently succeeding for unknown names.
            open(&name)?;
            KeyCredentialManager::DeleteAsync(&HSTRING::from(name.as_str()))
                .and_then(|op| op.join())
                .map_err(|e| win_error(&e, "deleting the credential"))
        })
        .await
    }

    async fn public_key(&self, platform_ref: &str) -> Result<PublicKey> {
        let name = platform_ref.to_owned();
        blocking(move || public_key_of(&open(&name)?)).await
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;

    // An RSA-2048 key (BCRYPT_RSAPUBLIC_BLOB) and its PKCS#1 v1.5 / SHA-256 signature over
    // `DATA`, generated with Python's `cryptography` (a fixed vector: changing `DATA` needs a
    // new signature).
    const BLOB: &str = "UlNBMQAIAAADAAAAAAEAAAAAAAAAAAAAAQABnuujDDqXJi30GyOWKBS7zQmE/WFPwmbYDAfqTpnGi+mngeqt7/Yj6wvgoe8aP9Tm+i3YsxqkBr95NVmI5EeNWywJGygbOvUdhIEZoa4PZCJZVT3cSL1rgpUsToCwcAq24/z44FleeAjwyK3lqplpDik1lSJ8OQeptu4scte8ANR05hacSQmHY38BkVLArZ4xqBCWNmBRNHKgbfZ5O0qbR3gIslkZcJx4tq1hMgL9NQ3Wqg2mDstwEKURpIjuD2Q0178nWlgIX9H2JcuzCjSQBgsDt0tTArYBPa+IE1m+/1ujCr1wOU7pHh14CLNeFctdaERPGAraMNdVd++Cuv7QKQ==";
    const SIG: &str = "U6Hm1RX/oz7Ttnm5IeoAfSZXe6Nqz6ztQ0AHIR7N3FCdFOYkIeMbTCg6EMqiuaH7xtRh2IwrjF0aqSUFJw4o6Z14LCBCiZW+cS+fthP7nZnhdrzDQ0KBuoRFZ8G5t2QDq+B7LNyxTSQQSyZVoLhmcVkgLaV0n16hFEKTXH74bP0HfL1lnVMemqaO/DqsW8FJ/qwit0dtsFhVqDOJKSbviOugS2IVuj9lVUMocII+ptP7HWdryM3ORGkQqdLtT9u+YfBAJkhdZcg4Tzvw3ZsSkzGDaClEGsvToSfXliJSJkMvGoMfPbpPFkxZp4R0PC5jMHs2lkwQ3aRW8Dr6Fh2i6Q==";
    const DATA: &[u8] = b"termwire/vault-unlock/windows-hello/v1 test";

    #[test]
    fn verifies_pkcs1_signatures_with_cng() {
        let blob = STANDARD.decode(BLOB).unwrap();
        let sig = STANDARD.decode(SIG).unwrap();
        verify_rsa_pkcs1_sha256(&blob, DATA, &sig).unwrap();
        assert!(matches!(
            verify_rsa_pkcs1_sha256(&blob, b"other data", &sig),
            Err(Error::InvalidSignature)
        ));
        let mut bad = sig.clone();
        bad[10] ^= 1;
        assert!(matches!(
            verify_rsa_pkcs1_sha256(&blob, DATA, &bad),
            Err(Error::InvalidSignature)
        ));
        assert!(verify_rsa_pkcs1_sha256(&blob[..20], DATA, &sig).is_err());
    }

    /// Needs Windows Hello and a person: `cargo test -p hw-keys -- --ignored hello_unlock`.
    /// Creates a key (Hello prompt), signs twice (two prompts), checks that the signatures
    /// are identical, then deletes the key.
    #[tokio::test]
    #[ignore = "needs Windows Hello and a person to approve three prompts"]
    async fn hello_unlock_key_is_deterministic() {
        let backend = WindowsHelloBackend::new();
        let key = backend.create_unlock_key("test").await.unwrap();
        let a = backend
            .sign_unlock_challenge(&key.name, b"challenge", &key.public_blob)
            .await
            .unwrap();
        let b = backend
            .sign_unlock_challenge(&key.name, b"challenge", &key.public_blob)
            .await
            .unwrap();
        assert_eq!(*a, *b);
        backend.delete_unlock_key(&key.name).await.unwrap();
    }
}
