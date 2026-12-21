// SPDX-License-Identifier: GPL-3.0-or-later
//! Keychain commands: generate, import and enroll SSH keys. Private key material is parsed and
//! stored only in the Rust core; the UI receives public metadata.

use crate::commands::blocking;
use crate::commands::entities::{VAULT_CHANGED, VaultChanged};
use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::net;
use crate::state::AppState;
use core_model::{KeyAlgorithm, KeyId, KeyMeta, KeyStorage};
use serde::{Deserialize, Serialize};
use specta::Type;
use ssh_engine::keys::{self as k, GenerateOptions, KeyError};
use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GenerateAlgorithm {
    Ed25519,
    EcdsaP256,
    EcdsaP384,
    Rsa,
}

#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GenerateKeyRequest {
    pub label: String,
    pub algorithm: GenerateAlgorithm,
    pub bits: Option<u32>,
    pub passphrase: Option<String>,
    pub save_passphrase: bool,
}

impl std::fmt::Debug for GenerateKeyRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GenerateKeyRequest")
            .field("label", &self.label)
            .field("algorithm", &self.algorithm)
            .finish_non_exhaustive()
    }
}

#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportKeyRequest {
    pub label: String,
    pub private_key: String,
    pub passphrase: Option<String>,
    pub certificate: Option<String>,
    pub save_passphrase: bool,
}

impl std::fmt::Debug for ImportKeyRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImportKeyRequest")
            .field("label", &self.label)
            .finish_non_exhaustive()
    }
}

fn map_key(e: KeyError) -> CmdError {
    match e {
        KeyError::NeedsPassphrase => CmdError::new(
            ErrorCode::Authentication,
            "this key is encrypted: enter its passphrase",
        ),
        KeyError::WrongPassphrase => {
            CmdError::new(ErrorCode::Authentication, "wrong passphrase for this key")
        }
        other => CmdError::invalid(other.to_string()),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn notify(app: &AppHandle) {
    let _ = app.emit(VAULT_CHANGED, VaultChanged { kind: "key".into() });
}

/// Generates a new key pair in the vault.
#[tauri::command]
#[specta::specta]
pub async fn key_generate(
    app: AppHandle,
    state: State<'_, AppState>,
    request: GenerateKeyRequest,
) -> CmdResult<String> {
    let passphrase = request
        .passphrase
        .map(Zeroizing::new)
        .filter(|p| !p.is_empty());
    let algorithm = match request.algorithm {
        GenerateAlgorithm::Ed25519 => KeyAlgorithm::Ed25519,
        GenerateAlgorithm::EcdsaP256 => KeyAlgorithm::EcdsaP256,
        GenerateAlgorithm::EcdsaP384 => KeyAlgorithm::EcdsaP384,
        GenerateAlgorithm::Rsa => KeyAlgorithm::Rsa,
    };
    let opts = GenerateOptions {
        algorithm,
        rsa_bits: request.bits.unwrap_or(4096).clamp(3072, 8192),
        comment: request.label.clone(),
        passphrase: passphrase.clone(),
    };
    // RSA generation can take a while: keep it off the async executor.
    let generated = tauri::async_runtime::spawn_blocking(move || k::generate(&opts))
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
        .map_err(map_key)?;
    let id = state.with_vault(|v| {
        let secret = v.put_secret(generated.private_key_pem.as_bytes(), false)?;
        let pass_ref = match (&passphrase, request.save_passphrase) {
            (Some(p), true) => Some(v.put_secret(p.as_bytes(), false)?),
            _ => None,
        };
        let meta = KeyMeta {
            id: KeyId::new(),
            label: request.label.clone(),
            algorithm: generated.algorithm,
            bits: (generated.algorithm == KeyAlgorithm::Rsa).then_some(generated.bits),
            public_key: generated.public_key.clone(),
            fingerprint: generated.fingerprint.clone(),
            storage: KeyStorage::Vault { secret },
            encrypted: passphrase.is_some(),
            passphrase: pass_ref,
            certificate: None,
            created_at: now_ms(),
            updated_at: now_ms(),
        };
        v.put(&meta)?;
        Ok(meta.id.to_string())
    })?;
    notify(&app);
    Ok(id)
}

fn store_imported(
    state: &AppState,
    label: &str,
    pem: &str,
    passphrase: Option<&Zeroizing<String>>,
    save_passphrase: bool,
    certificate: Option<String>,
    id: Option<KeyId>,
) -> CmdResult<String> {
    // Decoded to make sure it opens before it is stored.
    let (_, info) = k::decode_and_inspect(pem, passphrase.map(|p| p.as_str())).map_err(map_key)?;
    store_decoded(
        state,
        &info,
        label,
        pem,
        passphrase,
        save_passphrase,
        certificate,
        id,
    )
}

/// [`store_imported`] with the key decoded already (as `info`).
#[allow(clippy::too_many_arguments)]
fn store_decoded(
    state: &AppState,
    info: &k::KeyInfo,
    label: &str,
    pem: &str,
    passphrase: Option<&Zeroizing<String>>,
    save_passphrase: bool,
    certificate: Option<String>,
    id: Option<KeyId>,
) -> CmdResult<String> {
    let public_key = info
        .public_key
        .clone()
        .ok_or_else(|| CmdError::invalid("could not derive the public key"))?;
    let algorithm = info
        .algorithm
        .ok_or_else(|| CmdError::invalid("unsupported key algorithm"))?;
    if let Some(cert) = &certificate {
        k::parse_certificate(cert).map_err(map_key)?;
    }
    state.with_vault(|v| {
        let secret = v.put_secret(pem.as_bytes(), false)?;
        let pass_ref = match (passphrase, save_passphrase) {
            (Some(p), true) => Some(v.put_secret(p.as_bytes(), false)?),
            _ => None,
        };
        let meta = KeyMeta {
            id: id.unwrap_or_default(),
            label: if label.trim().is_empty() {
                info.comment
                    .clone()
                    .unwrap_or_else(|| "Imported key".into())
            } else {
                label.to_owned()
            },
            algorithm,
            bits: info.bits,
            public_key,
            fingerprint: info.fingerprint.clone().unwrap_or_default(),
            storage: KeyStorage::Vault { secret },
            encrypted: info.encrypted,
            passphrase: pass_ref,
            certificate: certificate.filter(|c| !c.trim().is_empty()),
            created_at: now_ms(),
            updated_at: now_ms(),
        };
        v.put(&meta)?;
        Ok(meta.id.to_string())
    })
}

/// Imports a private key (OpenSSH, PEM or PuTTY).
#[tauri::command]
#[specta::specta]
pub async fn key_import(app: AppHandle, request: ImportKeyRequest) -> CmdResult<String> {
    let pem = Zeroizing::new(request.private_key);
    let options = ImportOptions {
        label: request.label,
        passphrase: request.passphrase,
        certificate: request.certificate,
        save_passphrase: request.save_passphrase,
    };
    blocking(app.clone(), move |state| {
        import_pem(&app, state, &pem, options)
    })
    .await
}

/// Options for importing a key file picked with [`key_pick_file`].
#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    pub label: String,
    pub passphrase: Option<String>,
    pub certificate: Option<String>,
    pub save_passphrase: bool,
}

impl std::fmt::Debug for ImportOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImportOptions")
            .field("label", &self.label)
            .finish_non_exhaustive()
    }
}

fn import_pem(
    app: &AppHandle,
    state: &AppState,
    pem: &Zeroizing<String>,
    options: ImportOptions,
) -> CmdResult<String> {
    let passphrase = options
        .passphrase
        .map(Zeroizing::new)
        .filter(|p| !p.is_empty());
    // Decoded once (decrypting a key with a passphrase takes a while), to tell a security
    // key file and to make sure the key opens before it is stored.
    let (decoded, info) =
        k::decode_and_inspect(pem, passphrase.as_ref().map(|p| p.as_str())).map_err(map_key)?;
    if let Some((key, comment)) = security_key(&decoded).map_err(map_hw)? {
        let label = if options.label.trim().is_empty() {
            comment
        } else {
            options.label
        };
        let id = state.with_vault(|v| {
            let secret = v.put_secret(key.key_handle(), false)?;
            let meta = sk_key_meta(&key, &label, secret);
            v.put(&meta)?;
            Ok(meta.id.to_string())
        })?;
        notify(app);
        return Ok(id);
    }
    let id = store_decoded(
        state,
        &info,
        &options.label,
        pem,
        passphrase.as_ref(),
        options.save_passphrase,
        options.certificate,
        None,
    )?;
    notify(app);
    Ok(id)
}

const MAX_KEY_FILE: u64 = 64 * 1024;

/// Reads a private key file (max 64 KiB; no network or device paths).
fn read_key_file(path: &std::path::Path) -> CmdResult<Zeroizing<String>> {
    let bytes = Zeroizing::new(crate::commands::data::read_bounded(path, MAX_KEY_FILE)?);
    let text =
        std::str::from_utf8(&bytes).map_err(|_| CmdError::invalid("the key file is not text"))?;
    Ok(Zeroizing::new(text.to_owned()))
}

/// A key file chosen with [`key_pick_file`]. Only its name and whether it is encrypted reach
/// the UI; the contents stay in the core until imported or discarded.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickedKeyFile {
    pub name: String,
    pub encrypted: bool,
}

static PICKED_KEY: parking_lot::Mutex<Option<Zeroizing<String>>> = parking_lot::const_mutex(None);

/// Lets the user choose a private key file in the native dialog and reads it. `None` when
/// cancelled. Import it with [`key_import_picked`].
#[tauri::command]
#[specta::specta]
pub async fn key_pick_file(
    window: tauri::Window,
    title: String,
) -> CmdResult<Option<PickedKeyFile>> {
    let Some(path) = crate::commands::data::pick_open_path(&window, &title).await else {
        return Ok(None);
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let pem = tauri::async_runtime::spawn_blocking(move || read_key_file(&path))
        .await
        .map_err(|e| CmdError::internal(e.to_string()))??;
    let info = k::inspect_private_key(&pem, None).map_err(map_key)?;
    *PICKED_KEY.lock() = Some(pem);
    Ok(Some(PickedKeyFile {
        name,
        encrypted: info.encrypted,
    }))
}

/// Imports the key file chosen with [`key_pick_file`]. On an error (e.g. a wrong passphrase)
/// the file stays chosen, so the import can be retried.
#[tauri::command]
#[specta::specta]
pub async fn key_import_picked(app: AppHandle, request: ImportOptions) -> CmdResult<String> {
    let pem = PICKED_KEY
        .lock()
        .clone()
        .ok_or_else(|| CmdError::invalid("choose a key file first"))?;
    let id = blocking(app.clone(), move |state| {
        import_pem(&app, state, &pem, request)
    })
    .await?;
    *PICKED_KEY.lock() = None;
    Ok(id)
}

/// Forgets the key file chosen with [`key_pick_file`].
#[tauri::command]
#[specta::specta]
pub fn key_discard_picked() {
    *PICKED_KEY.lock() = None;
}

/// Forgets a chosen key file when the vault locks: its private key must not stay in memory
/// once everything else secret is gone.
pub(crate) fn forget_picked_on_lock() {
    *PICKED_KEY.lock() = None;
}

/// Maps a security key error to a command error the UI can act on.
#[cfg_attr(mobile, allow(dead_code))]
fn map_hw(e: hw_keys::Error) -> CmdError {
    use hw_keys::Error as E;
    let code = match &e {
        E::Cancelled => ErrorCode::Cancelled,
        E::PinInvalid | E::PinBlocked | E::PinRequired => ErrorCode::Authentication,
        E::NoDevice | E::KeyNotFound => ErrorCode::NotFound,
        E::AlreadyExists => ErrorCode::Conflict,
        E::Malformed { .. } | E::InvalidSignature | E::SshKey(_) => ErrorCode::Invalid,
        _ => ErrorCode::Unsupported,
    };
    CmdError::new(code, e.to_string())
}

/// Recognizes the key of an OpenSSH security key file (`ssh-keygen -t ed25519-sk`,
/// `ssh-keygen -K`). Such a file holds no private key, only the authenticator's key handle,
/// so it is stored as a FIDO2 key (handle in the vault) that signs through the security key.
/// Returns `None` for any other key.
fn security_key(
    key: &ssh_engine::ssh_key::PrivateKey,
) -> Result<Option<(hw_keys::SkKey, String)>, hw_keys::Error> {
    use ssh_engine::ssh_key::private::KeypairData;
    let (flags, handle) = match key.key_data() {
        KeypairData::SkEd25519(sk) => (sk.flags(), sk.key_handle()),
        KeypairData::SkEcdsaSha2NistP256(sk) => (sk.flags(), sk.key_handle()),
        _ => return Ok(None),
    };
    let sk = hw_keys::SkKey::from_public_key(key.public_key(), flags, handle.to_vec())?;
    let comment = key.comment().to_string();
    let comment = match comment.trim() {
        "" => "Security key".to_owned(),
        c => c.chars().take(128).collect(),
    };
    Ok(Some((sk, comment)))
}

/// Vault metadata for a security key whose key handle is stored as `secret`.
fn sk_key_meta(key: &hw_keys::SkKey, label: &str, secret: core_model::SecretRef) -> KeyMeta {
    KeyMeta {
        id: KeyId::new(),
        label: label.to_owned(),
        algorithm: key.algorithm().into(),
        bits: None,
        public_key: key.public_key_openssh(label),
        fingerprint: key.fingerprint(),
        storage: key.key_storage(secret),
        encrypted: false,
        passphrase: None,
        certificate: None,
        created_at: now_ms(),
        updated_at: now_ms(),
    }
}

/// Enrolls a FIDO2 security key (touch and, if configured, PIN on the device).
#[tauri::command]
#[specta::specta]
pub async fn key_enroll_fido2(
    app: AppHandle,
    state: State<'_, AppState>,
    label: String,
) -> CmdResult<String> {
    #[cfg(desktop)]
    {
        let pin = crate::net::ui_pin(crate::net::Asker::Global(app.clone()));
        let options = hw_keys::fido2::EnrollOptions {
            user_name: "termwire".into(),
            ..hw_keys::fido2::EnrollOptions::default()
        };
        let enrollment = hw_keys::fido2::enroll(&options, pin.as_ref())
            .await
            .map_err(map_hw)?;
        let key = enrollment.key;
        let id = state.with_vault(|v| {
            let secret = v.put_secret(key.key_handle(), false)?;
            let meta = sk_key_meta(&key, &label, secret);
            v.put(&meta)?;
            Ok(meta.id.to_string())
        })?;
        notify(&app);
        Ok(id)
    }
    #[cfg(mobile)]
    {
        let _ = (app, state, label);
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "security keys are enrolled through the system on this device",
        ))
    }
}

/// Outcome of [`key_import_fido2_resident`].
#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResidentImport {
    /// Keys added to the vault.
    pub imported: u32,
    /// SSH keys on the security key that were already in the vault.
    pub skipped: u32,
}

/// Label for an imported resident key: the application without `ssh:` (or `fallback`
/// for the default `ssh:`), plus the user name unless it is OpenSSH's default.
#[cfg_attr(mobile, allow(dead_code))]
fn resident_label(application: &str, user_name: &str, fallback: &str) -> String {
    let name = application
        .get(..4)
        .filter(|p| p.eq_ignore_ascii_case("ssh:"))
        .map_or(application, |_| &application[4..])
        .trim();
    let base = if name.is_empty() {
        fallback.trim()
    } else {
        name
    };
    let base = if base.is_empty() {
        "Security key"
    } else {
        base
    };
    let user = user_name.trim();
    let label = if user.is_empty() || user == "openssh" || user == "termwire" {
        base.to_owned()
    } else {
        format!("{base} ({user})")
    };
    label.chars().take(128).collect()
}

/// Imports the resident SSH keys stored on a FIDO2 security key, like `ssh-keygen -K`.
/// Asks for the security key PIN through the usual prompt; keys already in the vault (same
/// fingerprint) are skipped. `label` names keys created with the default application.
#[tauri::command]
#[specta::specta]
pub async fn key_import_fido2_resident(
    app: AppHandle,
    state: State<'_, AppState>,
    label: String,
) -> CmdResult<ResidentImport> {
    #[cfg(desktop)]
    {
        let pin = crate::net::ui_pin(crate::net::Asker::Global(app.clone()));
        let keys =
            hw_keys::fido2::load_resident_keys(&hw_keys::fido2::DeviceSelector::Auto, pin.as_ref())
                .await
                .map_err(map_hw)?;
        let summary = state.with_vault(|v| {
            let mut known: std::collections::HashSet<String> = v
                .list::<KeyMeta>()?
                .into_iter()
                .map(|k| k.fingerprint)
                .collect();
            let mut summary = ResidentImport {
                imported: 0,
                skipped: 0,
            };
            for resident in &keys {
                let key = &resident.key;
                if !known.insert(key.fingerprint()) {
                    summary.skipped += 1;
                    continue;
                }
                let name = resident_label(key.application(), &resident.user_name, &label);
                let secret = v.put_secret(key.key_handle(), false)?;
                v.put(&sk_key_meta(key, &name, secret))?;
                summary.imported += 1;
            }
            Ok(summary)
        })?;
        if summary.imported > 0 {
            notify(&app);
        }
        Ok(summary)
    }
    #[cfg(mobile)]
    {
        let _ = (app, state, label);
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "security keys are not supported on this device",
        ))
    }
}

/// Creates a non-exportable key in the device's secure hardware (Secure Enclave, Windows
/// Hello / TPM, Android Keystore).
#[tauri::command]
#[specta::specta]
pub async fn key_create_hardware(
    app: AppHandle,
    state: State<'_, AppState>,
    label: String,
) -> CmdResult<String> {
    let backend = crate::mobile::hardware_backend();
    // Says why, e.g. on Linux: no TPM, or no permission to open /dev/tpmrm0.
    backend.check_available().await.map_err(|e| {
        let reason = match e {
            hw_keys::Error::Unsupported(reason) => reason.to_owned(),
            other => other.to_string(),
        };
        CmdError::new(ErrorCode::Unsupported, reason)
    })?;
    let signer = hw_keys::platform::PlatformSigner::create(
        backend,
        &label,
        hw_keys::platform::AccessPolicy::default(),
    )
    .await
    .map_err(|e| CmdError::new(ErrorCode::Unsupported, e.to_string()))?;
    use hw_keys::HardwareSigner as _;
    let id = state.with_vault(|v| {
        let meta = KeyMeta {
            id: KeyId::new(),
            label: label.clone(),
            algorithm: signer.key_algorithm(),
            bits: None,
            public_key: signer.public_key_openssh(),
            fingerprint: signer.fingerprint(),
            storage: signer.key_storage(),
            encrypted: false,
            passphrase: None,
            certificate: None,
            created_at: now_ms(),
            updated_at: now_ms(),
        };
        v.put(&meta)?;
        Ok(meta.id.to_string())
    })?;
    notify(&app);
    Ok(id)
}

/// Appends a key's public half to `~/.ssh/authorized_keys` on a saved host.
#[tauri::command]
#[specta::specta]
pub async fn key_export_to_host(
    app: AppHandle,
    state: State<'_, AppState>,
    key_id: String,
    host_id: String,
) -> CmdResult<bool> {
    let public = state.with_vault(|v| {
        Ok(v.get::<KeyMeta>(&key_id)?
            .ok_or_else(|| CmdError::not_found("key not found"))?
            .public_key)
    })?;
    let pool = tauri::Manager::state::<net::ConnectionPool>(&app);
    let conn = pool.get(&app, &host_id).await?;
    let outcome = k::export_to_host(&conn, &public, None)
        .await
        .map_err(net::map_ssh)?;
    Ok(matches!(outcome, k::ExportOutcome::Added))
}

/// Imports a key referenced by another client's configuration (e.g. `IdentityFile`).
pub fn import_key_file(state: &AppState, key: &importers::ImportedKey) -> CmdResult<()> {
    let pem = match &key.material {
        importers::KeyMaterial::Private { pem } => pem.clone(),
        importers::KeyMaterial::Unloaded => {
            let path = key
                .source_path
                .as_deref()
                .ok_or_else(|| CmdError::invalid("no key file path"))?;
            let expanded = path.strip_prefix("~/").map_or_else(
                || std::path::PathBuf::from(path),
                |rest| {
                    std::env::var_os("HOME")
                        .or_else(|| std::env::var_os("USERPROFILE"))
                        .map(|h| std::path::PathBuf::from(h).join(rest))
                        .unwrap_or_default()
                },
            );
            read_key_file(&expanded)?
        }
        _ => return Err(CmdError::invalid("only private keys can be imported")),
    };
    // Encrypted keys are stored as-is; the passphrase is asked for on first use.
    match store_imported(state, &key.label, &pem, None, false, None, Some(key.id)) {
        Err(e) if e.code == ErrorCode::Authentication => {
            let info = k::inspect_private_key(&pem, None).map_err(map_key)?;
            state.with_vault(|v| {
                let secret = v.put_secret(pem.as_bytes(), false)?;
                v.put(&KeyMeta {
                    id: key.id,
                    label: key.label.clone(),
                    algorithm: info.algorithm.unwrap_or(KeyAlgorithm::Ed25519),
                    bits: info.bits,
                    public_key: info.public_key.clone().unwrap_or_default(),
                    fingerprint: info.fingerprint.clone().unwrap_or_default(),
                    storage: KeyStorage::Vault { secret },
                    encrypted: true,
                    passphrase: None,
                    certificate: None,
                    created_at: now_ms(),
                    updated_at: now_ms(),
                })?;
                Ok(())
            })
        }
        other => other.map(|_| ()),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn resident_key_labels() {
        let label = resident_label;
        assert_eq!(label("ssh:", "openssh", "Security key"), "Security key");
        assert_eq!(
            label("ssh:", "", "Sicherheitsschlüssel"),
            "Sicherheitsschlüssel"
        );
        assert_eq!(
            label("ssh:", "alice", "Security key"),
            "Security key (alice)"
        );
        assert_eq!(label("ssh:work", "openssh", "Security key"), "work");
        assert_eq!(label("SSH:Prod", "bob", "Security key"), "Prod (bob)");
        assert_eq!(label("ssh:  ", "termwire", ""), "Security key");
        assert_eq!(label("ssh:é", &"u".repeat(300), "k").chars().count(), 128);
    }

    #[test]
    fn security_key_files_become_fido2_keys() {
        // An `ssh-keygen -t ed25519-sk` style file, as written by hw-keys.
        let point = [
            0xd4, 0xa8, 0x12, 0x51, 0x65, 0x78, 0x7f, 0xa7, 0x37, 0xcd, 0xc5, 0xa0, 0xba, 0xaa,
            0x7a, 0x92, 0x63, 0x37, 0xec, 0xbb, 0x1a, 0xce, 0x65, 0xae, 0x7e, 0xea, 0x5e, 0x30,
            0x6a, 0x41, 0x9c, 0xae,
        ];
        let flags = hw_keys::sk::key_flags::USER_PRESENCE_REQUIRED
            | hw_keys::sk::key_flags::USER_VERIFICATION_REQUIRED;
        let original = hw_keys::SkKey::new(
            hw_keys::SkAlgorithm::Ed25519,
            &point,
            "ssh:work",
            flags,
            vec![7; 48],
        )
        .unwrap();
        let file = original.to_openssh_private_key("yubikey").unwrap();
        let decoded = k::decode_private_key(&file, None).unwrap();
        let (key, comment) = security_key(&decoded).unwrap().unwrap();
        assert_eq!(key, original);
        assert_eq!(comment, "yubikey");
        let meta = sk_key_meta(&key, "Work", core_model::SecretRef::new());
        assert_eq!(meta.algorithm, KeyAlgorithm::SkEd25519);
        assert!(matches!(
            meta.storage,
            KeyStorage::Fido2 {
                require_pin: true,
                require_presence: true,
                ..
            }
        ));

        // Ordinary keys are left to the regular import.
        let regular = k::generate(&GenerateOptions::new(KeyAlgorithm::Ed25519)).unwrap();
        let regular = k::decode_private_key(&regular.private_key_pem, None).unwrap();
        assert!(security_key(&regular).unwrap().is_none());
    }

    #[test]
    fn key_files_are_bounded_text() {
        let dir = tempfile::tempdir().unwrap();
        let ok = dir.path().join("id");
        std::fs::write(&ok, "-----BEGIN OPENSSH PRIVATE KEY-----").unwrap();
        assert!(read_key_file(&ok).unwrap().starts_with("-----BEGIN"));
        let big = dir.path().join("big");
        std::fs::write(&big, vec![b'a'; MAX_KEY_FILE as usize + 1]).unwrap();
        assert!(read_key_file(&big).is_err());
        let binary = dir.path().join("bin");
        std::fs::write(&binary, [0xff, 0xfe]).unwrap();
        assert!(read_key_file(&binary).is_err());
        assert!(read_key_file(dir.path()).is_err());
    }

    #[test]
    fn hardware_errors_map_to_codes() {
        let code = |e| map_hw(e).code;
        assert_eq!(code(hw_keys::Error::Cancelled), ErrorCode::Cancelled);
        assert_eq!(code(hw_keys::Error::PinInvalid), ErrorCode::Authentication);
        assert_eq!(code(hw_keys::Error::NoDevice), ErrorCode::NotFound);
        assert_eq!(code(hw_keys::Error::AlreadyExists), ErrorCode::Conflict);
        assert_eq!(
            code(hw_keys::Error::Unsupported("x")),
            ErrorCode::Unsupported
        );
    }
}
