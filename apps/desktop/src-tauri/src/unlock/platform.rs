// SPDX-License-Identifier: GPL-3.0-or-later
//! The real platform services behind the unlock traits.
//!
//! **Device unlock**
//!
//! * Windows — [`hello::HelloDevice`]: a per-vault Windows Hello key (`KeyCredentialManager`,
//!   RSA-2048, TPM-backed where a TPM exists). The factor is its RSASSA-PKCS1-v1_5/SHA-256
//!   signature over `"termwire/vault-unlock/windows-hello/v1|" ‖ challenge`, where
//!   `challenge` is 32 random bytes stored in the slot. PKCS#1 v1.5 signatures are
//!   deterministic, every signature is verified against the public key recorded at
//!   enrollment, and the vault crate runs it through HKDF. Nothing that opens the vault is
//!   stored in Credential Manager; producing the signature needs the TPM-held private key and
//!   a Hello gesture. (KeyCredentialManager can only sign, not decrypt, so a signature is the
//!   only Hello-gated secret it can produce with public, safe APIs; NCrypt's Passport KSP
//!   could decrypt, but through undocumented UI policies and raw FFI.)
//! * macOS — [`touch_id::TouchIdDevice`]: a Secure Enclave P-256 key with the access control
//!   `privateKeyUsage | userPresence` wraps 32 random bytes with ECIES
//!   (`eciesEncryptionCofactorVariableIVX963SHA256AESGCM`); the ciphertext is stored in the
//!   slot and only the Secure Enclave, after Touch ID or the Mac password, can unwrap it.
//! * Linux, iOS, Android — [`KeyStoreDevice`]: 32 random bytes in the OS key store (Secret
//!   Service, iOS Keychain this-device-only, Android Keystore), as before.
//!
//! **Stored PINs** (PIN unlock not tied to the session) keep their device secret in the TPM on
//! Windows ([`PcpTpm`], `hw_keys::platform::pcp`) and in the OS key store elsewhere, or where
//! Windows has no TPM.
//!
//! **Passkeys** use `hw_keys::fido2::prf` on desktop; mobile has no passkey support yet.

use std::sync::Arc;

use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::{
    DeviceKind, DeviceUnavailable, DeviceUnlock, Enrolled, KeyStore, PasskeyAuth, meta_str,
    random_hex,
};
use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::keystore::OsKeyStore;

/// This platform's device unlock.
pub fn device() -> Arc<dyn DeviceUnlock> {
    #[cfg(windows)]
    {
        Arc::new(hello::HelloDevice::default())
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(touch_id::TouchIdDevice::default())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Arc::new(KeyStoreDevice(OsKeyStore))
    }
}

/// This platform's passkey support.
pub fn passkeys() -> Arc<dyn PasskeyAuth> {
    #[cfg(desktop)]
    {
        Arc::new(fido::Fido2Passkeys)
    }
    #[cfg(mobile)]
    {
        Arc::new(NoPasskeys)
    }
}

/// The OS key store.
pub fn key_store() -> Arc<dyn KeyStore> {
    Arc::new(OsKeyStore)
}

/// The TPM through Windows' Platform Crypto Provider: holds stored PINs' device secrets.
#[cfg(windows)]
#[derive(Debug, Clone, Copy, Default)]
pub struct PcpTpm;

#[cfg(windows)]
impl super::PinTpm for PcpTpm {
    fn available(&self) -> bool {
        hw_keys::platform::pcp::available()
    }

    fn seal(&self, name: &str, pin: &str, secret: &[u8]) -> CmdResult<Vec<u8>> {
        Ok(hw_keys::platform::pcp::seal(name, pin, secret)?)
    }

    fn unseal(
        &self,
        name: &str,
        pin: &str,
        wrapped: &[u8],
    ) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
        use hw_keys::platform::pcp::Unsealed;
        match hw_keys::platform::pcp::unseal(name, pin, wrapped) {
            Ok(Unsealed::Secret(secret)) => Ok(Some(secret)),
            Ok(Unsealed::WrongPin) => Ok(None),
            Err(hw_keys::Error::PinBlocked) => Err(CmdError::new(
                ErrorCode::Authentication,
                "the TPM is locked after too many wrong PINs; wait a while or use another unlock method",
            )),
            Err(hw_keys::Error::KeyNotFound) => Err(CmdError::new(
                ErrorCode::Authentication,
                "the PIN's TPM key is missing; use another unlock method",
            )),
            Err(e) => Err(e.into()),
        }
    }

    fn delete(&self, name: &str) -> CmdResult<()> {
        Ok(hw_keys::platform::pcp::delete(name)?)
    }
}

/// Device unlock through a key in the OS key store (no prompt of its own; on iOS and
/// Android the store is bound to the device).
#[derive(Debug, Clone, Copy, Default)]
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
pub struct KeyStoreDevice<K>(pub K);

#[async_trait::async_trait]
impl<K: KeyStore> DeviceUnlock for KeyStoreDevice<K> {
    fn kind(&self) -> DeviceKind {
        DeviceKind::KeyStore
    }

    async fn unavailable(&self) -> Option<DeviceUnavailable> {
        None
    }

    async fn enroll(&self, _label: &str) -> CmdResult<Enrolled> {
        let account = format!("vault-device:{}", random_hex::<16>()?);
        let mut key = Zeroizing::new(vec![0u8; 32]);
        getrandom::fill(&mut key).map_err(|e| CmdError::internal(e.to_string()))?;
        self.0.set(&account, &key)?;
        Ok(Enrolled {
            meta: json!({ "type": vault::KEY_STORE_DEVICE, "account": account }),
            factor: key,
        })
    }

    async fn factor(&self, meta: &Value) -> CmdResult<Zeroizing<Vec<u8>>> {
        self.0.get(meta_str(meta, "account")?)?.ok_or_else(|| {
            CmdError::new(
                ErrorCode::Authentication,
                "the device key is missing from the system key store; use another unlock method",
            )
        })
    }

    async fn remove(&self, meta: &Value) -> CmdResult<()> {
        self.0.delete(meta_str(meta, "account")?)
    }
}

#[cfg(windows)]
mod hello {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as B64;
    use hw_keys::platform::WindowsHelloBackend;
    use serde_json::{Value, json};
    use zeroize::Zeroizing;

    use crate::error::{CmdError, CmdResult};
    use crate::unlock::{
        DeviceKind, DeviceUnavailable, DeviceUnlock, Enrolled, meta_bytes, meta_str,
    };

    const DOMAIN: &[u8] = b"termwire/vault-unlock/windows-hello/v1|";

    fn message(challenge: &[u8]) -> Vec<u8> {
        [DOMAIN, challenge].concat()
    }

    #[derive(Debug, Default)]
    pub struct HelloDevice(WindowsHelloBackend);

    #[async_trait::async_trait]
    impl DeviceUnlock for HelloDevice {
        fn kind(&self) -> DeviceKind {
            DeviceKind::WindowsHello
        }

        async fn unavailable(&self) -> Option<DeviceUnavailable> {
            (!self.0.is_set_up().await).then_some(DeviceUnavailable::NotSetUp)
        }

        async fn enroll(&self, label: &str) -> CmdResult<Enrolled> {
            let key = self.0.create_unlock_key(label).await?;
            let mut challenge = [0u8; 32];
            getrandom::fill(&mut challenge).map_err(|e| CmdError::internal(e.to_string()))?;
            // Second prompt: the factor is the signature, so it must be produced once now.
            let signature = match self
                .0
                .sign_unlock_challenge(&key.name, &message(&challenge), &key.public_blob)
                .await
            {
                Ok(s) => s,
                Err(e) => {
                    let _ = self.0.delete_unlock_key(&key.name).await;
                    return Err(e.into());
                }
            };
            Ok(Enrolled {
                meta: json!({
                    "type": "windowsHello",
                    "credential": key.name,
                    "publicKey": B64.encode(&key.public_blob),
                    "challenge": B64.encode(challenge),
                }),
                factor: signature,
            })
        }

        async fn factor(&self, meta: &Value) -> CmdResult<Zeroizing<Vec<u8>>> {
            let name = meta_str(meta, "credential")?;
            let public = meta_bytes(meta, "publicKey")?;
            let challenge = meta_bytes(meta, "challenge")?;
            Ok(self
                .0
                .sign_unlock_challenge(name, &message(&challenge), &public)
                .await?)
        }

        async fn remove(&self, meta: &Value) -> CmdResult<()> {
            Ok(self
                .0
                .delete_unlock_key(meta_str(meta, "credential")?)
                .await?)
        }
    }
}

#[cfg(target_os = "macos")]
mod touch_id {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as B64;
    use hw_keys::platform::{PlatformKeyBackend as _, SecureEnclaveBackend};
    use serde_json::{Value, json};
    use zeroize::Zeroizing;

    use crate::error::{CmdError, CmdResult};
    use crate::unlock::{
        DeviceKind, DeviceUnavailable, DeviceUnlock, Enrolled, meta_bytes, meta_str,
    };

    #[derive(Debug, Default)]
    pub struct TouchIdDevice(SecureEnclaveBackend);

    #[async_trait::async_trait]
    impl DeviceUnlock for TouchIdDevice {
        fn kind(&self) -> DeviceKind {
            DeviceKind::TouchId
        }

        async fn unavailable(&self) -> Option<DeviceUnavailable> {
            // Unsigned and development builds lack the keychain entitlement.
            self.0
                .check_available()
                .await
                .err()
                .map(|_| DeviceUnavailable::UnsignedBuild)
        }

        async fn enroll(&self, label: &str) -> CmdResult<Enrolled> {
            let key = self.0.create_wrapping_key(label).await?;
            let mut secret = Zeroizing::new(vec![0u8; 32]);
            getrandom::fill(&mut secret).map_err(|e| CmdError::internal(e.to_string()))?;
            let wrapped = match self.0.wrap_secret(&key, &secret).await {
                Ok(w) => w,
                Err(e) => {
                    let _ = self.0.delete_wrapping_key(&key).await;
                    return Err(e.into());
                }
            };
            // Unwrap once (Touch ID prompt) so a broken setup fails now, not at next unlock.
            match self.0.unwrap_secret(&key, &wrapped).await {
                Ok(back) if *back == *secret => {}
                Ok(_) => {
                    let _ = self.0.delete_wrapping_key(&key).await;
                    return Err(CmdError::internal(
                        "the Secure Enclave returned a different secret",
                    ));
                }
                Err(e) => {
                    let _ = self.0.delete_wrapping_key(&key).await;
                    return Err(e.into());
                }
            }
            Ok(Enrolled {
                meta: json!({
                    "type": "touchId",
                    "key": key,
                    "wrapped": B64.encode(&wrapped),
                }),
                factor: secret,
            })
        }

        async fn factor(&self, meta: &Value) -> CmdResult<Zeroizing<Vec<u8>>> {
            let key = meta_str(meta, "key")?;
            let wrapped = meta_bytes(meta, "wrapped")?;
            let secret = self.0.unwrap_secret(key, &wrapped).await?;
            if secret.len() != 32 {
                return Err(CmdError::internal(
                    "the Secure Enclave returned a bad secret",
                ));
            }
            Ok(secret)
        }

        async fn remove(&self, meta: &Value) -> CmdResult<()> {
            Ok(self.0.delete_wrapping_key(meta_str(meta, "key")?).await?)
        }
    }
}

#[cfg(desktop)]
mod fido {
    use hw_keys::fido2::Transport;
    use hw_keys::fido2::prf;
    use zeroize::Zeroizing;

    use crate::error::CmdResult;
    use crate::unlock::PasskeyAuth;

    /// Hands the PIN typed on the lock screen to the security key (HID path only; on
    /// Windows the system asks for it).
    struct FixedPin(Option<Zeroizing<String>>);

    #[async_trait::async_trait]
    impl hw_keys::PinProvider for FixedPin {
        async fn pin(&self) -> Option<Zeroizing<String>> {
            self.0.clone()
        }

        fn touch_prompt(&self) {}
    }

    pub struct Fido2Passkeys;

    #[async_trait::async_trait]
    impl PasskeyAuth for Fido2Passkeys {
        fn unavailable(&self) -> Option<String> {
            prf::transport().err().map(|e| e.to_string())
        }

        fn needs_pin(&self) -> bool {
            matches!(prf::transport(), Ok(Transport::Hid))
        }

        async fn register(&self, label: &str, pin: Option<&str>) -> CmdResult<Vec<u8>> {
            let pin = FixedPin(pin.map(|p| Zeroizing::new(p.to_owned())));
            Ok(prf::register(label, &pin).await?)
        }

        async fn evaluate(
            &self,
            credentials: &[(Vec<u8>, [u8; 32])],
            pin: Option<&str>,
        ) -> CmdResult<(Vec<u8>, Zeroizing<[u8; 32]>)> {
            let pin = FixedPin(pin.map(|p| Zeroizing::new(p.to_owned())));
            let out = prf::evaluate(credentials, &pin).await?;
            Ok((out.credential_id, out.output))
        }
    }
}

#[cfg(mobile)]
struct NoPasskeys;

#[cfg(mobile)]
#[async_trait::async_trait]
impl PasskeyAuth for NoPasskeys {
    fn unavailable(&self) -> Option<String> {
        Some("passkey unlock is not available on this device yet".to_owned())
    }

    fn needs_pin(&self) -> bool {
        false
    }

    async fn register(&self, _label: &str, _pin: Option<&str>) -> CmdResult<Vec<u8>> {
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "passkeys are not available",
        ))
    }

    async fn evaluate(
        &self,
        _credentials: &[(Vec<u8>, [u8; 32])],
        _pin: Option<&str>,
    ) -> CmdResult<(Vec<u8>, Zeroizing<[u8; 32]>)> {
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "passkeys are not available",
        ))
    }
}
