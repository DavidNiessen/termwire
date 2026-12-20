// SPDX-License-Identifier: GPL-3.0-or-later
//! Vault lifecycle commands: select, create, unlock, lock, and manage the unlock methods
//! (key slots, see `crate::unlock`).

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::state::{AppState, OpenVault, SessionKey};
use crate::unlock::registry::{Startup, may_auto_unlock, startup_decision};
use crate::unlock::{
    self, DeviceKind, DeviceUnavailable, Inputs, MethodsInfo, Prepared, QuickSession, platform,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::atomic::Ordering;
use tauri::State;
use uuid::Uuid;
use vault::{CreateOptions, KdfParams, Slot, SlotKind, SlotSecret, Vault, VaultError};
use zeroize::{Zeroize as _, Zeroizing};

/// A vault known on this device.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub name: String,
    /// Milliseconds since the epoch.
    pub last_opened: Option<f64>,
}

/// What this device offers for unlocking.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnlockCapabilities {
    /// What "unlock with this device" uses here.
    pub device: DeviceKind,
    /// Whether device unlock can be set up now (e.g. Windows Hello is configured).
    pub device_available: bool,
    /// Why device unlock cannot be set up, if it cannot.
    pub device_unavailable: Option<DeviceUnavailable>,
    /// Why passkeys cannot be used here, if they cannot.
    pub passkey_unavailable: Option<String>,
    /// The app asks for the security key PIN itself (elsewhere the OS asks).
    pub passkey_needs_pin: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    /// Names of all vaults on this device.
    pub vaults: Vec<String>,
    /// All vaults on this device with registry details.
    pub entries: Vec<VaultEntry>,
    /// Name of the selected vault, if any.
    pub active: Option<String>,
    pub locked: bool,
    /// Unlock methods of the selected vault on this device.
    pub methods: MethodsInfo,
    /// The vault was just opened with a recovery code and needs a new master password.
    pub needs_new_password: bool,
    /// A password, security key, device credential or recovery codes were removed or
    /// replaced since the vault key was last rotated (see `vault_rotate_key`).
    pub rotation_suggested: bool,
    /// Unlock methods or settings found changed outside Termwire in the vault file, and
    /// undone (see `vault::Vault::integrity_issues`).
    pub integrity_issues: Vec<String>,
    pub capabilities: UnlockCapabilities,
}

#[derive(Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateVaultRequest {
    pub name: String,
    /// Master password. Optional, but strongly recommended.
    pub password: Option<String>,
    /// Also allow unlocking with Windows Hello / Touch ID / the key store on this device.
    pub device_unlock: bool,
}

impl std::fmt::Debug for CreateVaultRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CreateVaultRequest")
            .field("name", &self.name)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .field("device_unlock", &self.device_unlock)
            .finish()
    }
}

impl Drop for CreateVaultRequest {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

/// How to unlock.
#[derive(Clone, Deserialize, Type)]
#[serde(tag = "method", rename_all = "camelCase")]
pub enum UnlockRequest {
    Password {
        password: String,
    },
    /// Password and security key (two-factor unlock).
    TwoFactor {
        password: String,
        /// Security key PIN, when the app asks for it.
        pin: Option<String>,
    },
    /// Windows Hello, Touch ID or the key store.
    Device,
    Pin {
        pin: String,
    },
    Passkey {
        pin: Option<String>,
    },
    /// A single-use recovery code (forgotten password, lost security key).
    RecoveryCode {
        code: String,
    },
    /// The auto-unlock key, after an automatic lock (never as proof for a change).
    AutoUnlock,
}

/// Why the vault is being locked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LockReason {
    /// The user locked it (Lock vault, the shortcut): auto-unlock stays off, also across
    /// restarts, until the vault is unlocked with another method.
    Manual,
    /// Automatically: inactivity, sleep, the screen locking, the app going to the background,
    /// or leaving the vault for another screen. A vault with auto-unlock reopens with one
    /// click.
    Auto,
}

impl std::fmt::Debug for UnlockRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The method only: every field is a secret.
        let method = match self {
            Self::Password { .. } => "Password",
            Self::TwoFactor { .. } => "TwoFactor",
            Self::Device => "Device",
            Self::Pin { .. } => "Pin",
            Self::Passkey { .. } => "Passkey",
            Self::RecoveryCode { .. } => "RecoveryCode",
            Self::AutoUnlock => "AutoUnlock",
        };
        write!(f, "UnlockRequest::{method}(<redacted>)")
    }
}

// Wipes the secrets when the request is dropped.
impl Drop for UnlockRequest {
    fn drop(&mut self) {
        match self {
            Self::Password { password } => password.zeroize(),
            Self::TwoFactor { password, pin } => {
                password.zeroize();
                pin.zeroize();
            }
            Self::Pin { pin } => pin.zeroize(),
            Self::Passkey { pin } => pin.zeroize(),
            Self::RecoveryCode { code } => code.zeroize(),
            Self::Device | Self::AutoUnlock => {}
        }
    }
}

/// An unlock request from the UI, or the internal auto-unlock (never offered on the lock
/// screen: a vault the user locked stays locked until restart or an explicit unlock).
#[derive(Debug)]
enum Method {
    Ui(UnlockRequest),
    Auto,
}

fn kdf() -> CmdResult<KdfParams> {
    let p = if cfg!(any(target_os = "android", target_os = "ios")) {
        KdfParams::mobile()
    } else {
        KdfParams::desktop()
    };
    Ok(p?)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn join_err(e: impl std::fmt::Display) -> CmdError {
    CmdError::internal(e.to_string())
}

/// Creates the vaults directory (and its parents) if needed, readable only by the user.
pub(crate) fn create_vaults_dir(dir: &std::path::Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
        builder.mode(0o700).create(dir)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    builder.create(dir)
}

/// Asks the system once, in the background as the app starts, what it can unlock with: the
/// first answer can take a while (Windows Hello, the macOS keychain), and the first screen
/// waits for it. Only queries: nothing is prompted for or stored.
pub fn prepare_capabilities() {
    tauri::async_runtime::spawn(async {
        let _ = capabilities().await;
    });
}

async fn capabilities() -> UnlockCapabilities {
    let device = platform::device();
    let passkeys = platform::passkeys();
    let device_unavailable = device.unavailable().await;
    UnlockCapabilities {
        device: device.kind(),
        device_available: device_unavailable.is_none(),
        device_unavailable,
        passkey_unavailable: passkeys.unavailable(),
        passkey_needs_pin: passkeys.needs_pin(),
    }
}

/// Opens the preferred vault (locked) if none is selected, so the lock screen can show its
/// unlock methods.
fn ensure_selected(state: &AppState) -> CmdResult<()> {
    if state.vault.lock().is_some() {
        return Ok(());
    }
    let on_disk = state.vault_names()?;
    let Some(name) = state.update_registry(|r| r.preferred(&on_disk))? else {
        return Ok(());
    };
    let vault = Vault::open(state.vault_path(&name)?)?;
    let mut guard = state.vault.lock();
    if guard.is_none() {
        *guard = Some(OpenVault { name, vault });
    }
    Ok(())
}

async fn status(state: &AppState) -> CmdResult<VaultStatus> {
    ensure_selected(state)?;
    let names = state.vault_names()?;
    let entries = state.update_registry(|r| {
        r.vaults
            .iter()
            .filter(|e| names.contains(&e.name))
            .map(|e| VaultEntry {
                name: e.name.clone(),
                last_opened: e.last_opened.map(|t| t as f64),
            })
            .collect()
    })?;
    let (active, locked, methods, rotation_suggested, integrity_issues) =
        match state.vault.lock().as_ref() {
            Some(open) => (
                Some(open.name.clone()),
                open.vault.is_locked(),
                MethodsInfo::for_vault(
                    &open.vault,
                    state
                        .sessions
                        .lock()
                        .get(&(open.name.clone(), open.vault.vault_id())),
                ),
                open.vault.rotation_suggested(),
                open.vault.integrity_issues().to_vec(),
            ),
            None => (None, true, MethodsInfo::default(), false, Vec::new()),
        };
    let mut methods = methods;
    if let Some(name) = &active {
        methods.auto_unlock_ready =
            methods.auto_unlock && !state.update_registry(|r| r.locked_by_hand(name))?;
    }
    let needs_new_password = !locked && active.is_some() && *state.recovered.lock() == active;
    Ok(VaultStatus {
        vaults: names,
        entries,
        active,
        locked,
        methods,
        needs_new_password,
        rotation_suggested,
        integrity_issues,
        capabilities: capabilities().await,
    })
}

/// Records a successful unlock (or a new vault) in the registry, and applies the vault's
/// settings of this device that the core keeps (agent access, the quick terminal's profile).
pub fn record_opened(app: &tauri::AppHandle, state: &AppState, name: &str, id: Uuid) {
    record_opened_by(app, state, name, id, false);
}

/// [`record_opened`], for an unlock that may (`by_auto`: auto-unlock) not count as an unlock
/// with another method.
fn record_opened_by(app: &tauri::AppHandle, state: &AppState, name: &str, id: Uuid, by_auto: bool) {
    if let Err(e) = state.update_registry(|r| r.opened(name, id, now_ms())) {
        tracing::warn!(error = %e, "could not update the vault registry");
    }
    start_session(state, name, id, by_auto);
    crate::agent::vault_opened(app, true);
    #[cfg(desktop)]
    crate::quick::vault_opened(app);
}

/// Remembers that vault `id` was unlocked in this process (see [`AppState::sessions`]) and
/// prepares its session PIN.
///
/// Auto-unlock asks nothing, so it keeps a session that exists: otherwise locking and
/// auto-unlocking again would reset the count of wrong session PINs (and bring back a PIN
/// turned off after too many), and give unlimited guesses at the PIN.
fn start_session(state: &AppState, name: &str, id: Uuid, by_auto: bool) {
    if by_auto && state.sessions.lock().contains_key(&(name.to_owned(), id)) {
        return;
    }
    let session = state
        .vault
        .lock()
        .as_ref()
        .filter(|o| !o.vault.is_locked() && o.name == name && o.vault.vault_id() == id)
        .map(|o| QuickSession::after_unlock(&o.vault));
    if let Some(session) = session {
        state.sessions.lock().insert((name.to_owned(), id), session);
    }
}

/// What unlocking needs to know about a vault, read without holding its lock afterwards.
struct Snapshot {
    name: String,
    slots: Vec<Slot>,
    vault_id: Uuid,
    session_bound: bool,
    session_pin: bool,
}

impl Snapshot {
    fn of(name: &str, v: &Vault) -> Self {
        Self {
            name: name.to_owned(),
            slots: v.slots().to_vec(),
            vault_id: v.vault_id(),
            session_bound: v.session_bound(),
            session_pin: v.has_quick_pin(),
        }
    }

    /// The vault's entry in [`AppState::sessions`].
    fn key(&self) -> SessionKey {
        (self.name.clone(), self.vault_id)
    }

    /// Whether `request` is a session PIN.
    fn is_session_pin(&self, request: &UnlockRequest) -> bool {
        self.session_pin && matches!(request, UnlockRequest::Pin { .. })
    }
}

/// Runs one counted session PIN attempt for vault `vault_id`: `f` gets the in-memory wrap and
/// runs on a blocking thread (Argon2id). It returns `None` when it made no attempt (the vault
/// was unlocked in the meantime), which takes the count back without resetting it.
async fn session_pin_attempt(
    state: &AppState,
    key: SessionKey,
    f: impl FnOnce(vault::QuickUnlock) -> CmdResult<Option<Result<(), VaultError>>> + Send + 'static,
) -> CmdResult<()> {
    let wrap = unlock::begin_quick_attempt(state.sessions.lock().get_mut(&key))?;
    let outcome = tauri::async_runtime::spawn_blocking(move || f(wrap))
        .await
        .map_err(join_err)?;
    let mut sessions = state.sessions.lock();
    let result = match outcome {
        Ok(Some(result)) => result,
        other => {
            if let Some(s) = sessions.get_mut(&key) {
                s.failures = s.failures.saturating_sub(1);
            }
            return other.map(drop);
        }
    };
    unlock::end_quick_attempt(sessions.get_mut(&key), &result);
    result.map_err(|e| unlock::quick_error(e, sessions.get(&key)))
}

/// The PIN of a PIN request.
fn request_pin(request: &UnlockRequest) -> Zeroizing<String> {
    match request {
        UnlockRequest::Pin { pin } => Zeroizing::new(pin.clone()),
        _ => Zeroizing::new(String::new()),
    }
}

/// Records the currently open vault in the registry (after a restore or pairing).
pub fn record_current(app: &tauri::AppHandle, state: &AppState) {
    let current = state
        .vault
        .lock()
        .as_ref()
        .map(|o| (o.name.clone(), o.vault.vault_id()));
    if let Some((name, id)) = current {
        record_opened(app, state, &name, id);
    }
}

/// Selects vault `name`: locks and closes the current one (ending its sessions) if it is a
/// different vault, then opens `name` locked.
async fn select(app: &tauri::AppHandle, state: &AppState, name: &str) -> CmdResult<()> {
    let path = state.vault_path(name)?;
    if state.vault.lock().as_ref().is_some_and(|o| o.name == name) {
        return Ok(());
    }
    if !path.exists() || state.deleting.lock().contains(name) {
        return Err(CmdError::not_found(format!("no vault named {name}")));
    }
    close_current(app, state).await;
    let vault = Vault::open(&path)?;
    *state.vault.lock() = Some(OpenVault {
        name: name.to_owned(),
        vault,
    });
    let name = name.to_owned();
    state.update_registry(|r| r.select(&name))?;
    Ok(())
}

/// Locks the current vault (closing sessions, forwards, connections) and drops it.
async fn close_current(app: &tauri::AppHandle, state: &AppState) {
    let unlocked = state
        .vault
        .lock()
        .as_ref()
        .is_some_and(|o| !o.vault.is_locked());
    if unlocked {
        lock_inner(app).await;
    }
    *state.vault.lock() = None;
}

/// Returns the state of all vaults on this device.
#[tauri::command]
#[specta::specta]
pub async fn vault_status(state: State<'_, AppState>) -> CmdResult<VaultStatus> {
    status(&state).await
}

/// Runs once per process at startup: opens the last selected vault without a prompt if it
/// has an auto-unlock slot (and its key is in the key store); otherwise selects it for the
/// lock screen. Later calls (e.g. after a manual lock and a window reload) only return the
/// status, so a locked vault stays locked until the app restarts.
#[tauri::command]
#[specta::specta]
pub async fn vault_startup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<VaultStatus> {
    if state.startup_done.swap(true, Ordering::SeqCst) {
        return status(&state).await;
    }
    // Also tightens a directory created by an older version.
    if let Err(e) = create_vaults_dir(&state.vaults_dir()) {
        tracing::warn!(error = %e, "could not create the vaults directory");
    }
    let on_disk = state.vault_names()?;
    let registry = state.update_registry(|r| r.clone())?;
    let vaults_dir = state.vaults_dir();
    let decision = startup_decision(
        &registry,
        &on_disk,
        |name| {
            Vault::open(vaults_dir.join(format!("{name}.vault")))
                .is_ok_and(|v| v.slot_of(SlotKind::AutoUnlock).is_some())
        },
        true,
    );
    if let Startup::AutoUnlock(name) = decision
        && let Err(e) = unlock_with(&app, &state, &name, Method::Auto).await
    {
        tracing::warn!(error = %e, "auto-unlock failed; showing the lock screen");
    }
    status(&state).await
}

/// Switches to another vault: locks and closes the current one, then opens `name` — without
/// a prompt if it has auto-unlock on this device and was not locked by the user since the
/// app started, otherwise locked (lock screen).
#[tauri::command]
#[specta::specta]
pub async fn vault_select(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
) -> CmdResult<VaultStatus> {
    select(&app, &state, &name).await?;
    let has_slot =
        state.vault.lock().as_ref().is_some_and(|o| {
            o.vault.is_locked() && o.vault.slot_of(SlotKind::AutoUnlock).is_some()
        });
    let locked_by_hand = state.update_registry(|r| r.locked_by_hand(&name))?;
    if may_auto_unlock(has_slot, locked_by_hand)
        && let Err(e) = unlock_with(&app, &state, &name, Method::Auto).await
    {
        tracing::warn!(error = %e, "auto-unlock failed; showing the lock screen");
    }
    status(&state).await
}

/// Creates a new vault and opens it (locking and closing the current one).
#[tauri::command]
#[specta::specta]
pub async fn vault_create(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mut request: CreateVaultRequest,
) -> CmdResult<VaultStatus> {
    let password = request.password.take().map(Zeroizing::new);
    let path = state.vault_path(&request.name)?;
    if path.exists() {
        return Err(CmdError::invalid("a vault with this name already exists"));
    }
    create_vaults_dir(&state.vaults_dir())?;
    if password.as_ref().is_some_and(|p| p.chars().count() < 8) {
        return Err(CmdError::invalid(
            "the master password must have at least 8 characters",
        ));
    }
    if password.is_none() && !request.device_unlock {
        return Err(CmdError::invalid(
            "choose a master password or allow unlocking on this device",
        ));
    }
    let device = platform::device();
    if password.is_none() && device.kind() == DeviceKind::KeyStore {
        return Err(CmdError::invalid(
            "choose a master password: device unlock through the system key store cannot be the only way into a vault",
        ));
    }
    let prepared = if request.device_unlock {
        Some(unlock::prepare_device(device.as_ref(), &request.name).await?)
    } else {
        None
    };
    let kdf = kdf()?;
    let meta = prepared.as_ref().map(|p| p.meta.clone());
    let created = tauri::async_runtime::spawn_blocking(move || {
        Vault::create(
            &path,
            &CreateOptions {
                password: password.as_ref().map(|p| p.as_bytes()),
                kdf,
                slots: prepared.iter().map(Prepared::as_new).collect(),
            },
        )
    })
    .await
    .map_err(join_err)?;
    let vault = match created {
        Ok(v) => v,
        Err(e) => {
            // Roll back the Hello / Secure Enclave key or key-store entry.
            if let Some(meta) = meta {
                let _ = device.remove(&meta).await;
            }
            return Err(e.into());
        }
    };
    close_current(&app, &state).await;
    let id = vault.vault_id();
    *state.vault.lock() = Some(OpenVault {
        name: request.name.clone(),
        vault,
    });
    if let Err(e) = state.update_registry(|r| r.opened(&request.name, id, now_ms())) {
        tracing::warn!(error = %e, "could not update the vault registry");
    }
    start_session(&state, &request.name, id, false);
    // A new vault: the agent settings an older version kept for the device are another's.
    crate::agent::vault_opened(&app, false);
    status(&state).await
}

/// Gathers a slot's inputs (prompting for Hello / Touch ID / a security key if needed)
/// without holding the vault lock.
async fn gather(state: &AppState, snap: &Snapshot, method: &Method) -> CmdResult<Inputs> {
    let (slots, vault_id) = (snap.slots.as_slice(), snap.vault_id);
    let ks = platform::key_store();
    let request = match method {
        Method::Auto => return unlock::auto_input(slots, ks.as_ref(), vault_id),
        Method::Ui(r) => r,
    };
    if matches!(request, UnlockRequest::Device | UnlockRequest::Pin { .. })
        && !unlock::quick_allowed(
            snap.session_bound,
            slots,
            state.sessions.lock().contains_key(&snap.key()),
        )
    {
        return Err(unlock::quick_not_yet());
    }
    match request {
        UnlockRequest::Password { password } => unlock::password_input(slots, password),
        UnlockRequest::TwoFactor { password, pin } => {
            unlock::passkey_input(
                slots,
                platform::passkeys().as_ref(),
                Some(password),
                pin.as_deref(),
            )
            .await
        }
        UnlockRequest::Device => unlock::device_input(slots, platform::device().as_ref()).await,
        UnlockRequest::Pin { pin } => {
            // May ask the TPM, which takes a moment.
            let (slots, pin) = (slots.to_vec(), Zeroizing::new(pin.clone()));
            tauri::async_runtime::spawn_blocking(move || {
                unlock::pin_input(&slots, ks.as_ref(), vault_id, &pin)
            })
            .await
            .map_err(join_err)?
        }
        UnlockRequest::Passkey { pin } => {
            unlock::passkey_input(slots, platform::passkeys().as_ref(), None, pin.as_deref()).await
        }
        UnlockRequest::RecoveryCode { .. } => Err(CmdError::internal(
            "recovery codes are not gathered as slot inputs",
        )),
        // Unlocking with it goes through `Method::Auto`; it never confirms a change.
        UnlockRequest::AutoUnlock => Err(CmdError::invalid(
            "auto-unlock cannot confirm this; use another unlock method",
        )),
    }
}

fn recovery_code_error(e: vault::VaultError) -> CmdError {
    match e {
        vault::VaultError::Authentication => CmdError::new(
            ErrorCode::Authentication,
            "this recovery code is not valid for this vault, or it was used already",
        ),
        e => e.into(),
    }
}

/// Unlocks vault `name` with a recovery code, which is used up. The vault then needs a new
/// master password ([`VaultStatus::needs_new_password`]).
async fn unlock_with_recovery_code(
    app: &tauri::AppHandle,
    state: &AppState,
    name: &str,
    code: &str,
) -> CmdResult<()> {
    select(app, state, name).await?;
    let code = Zeroizing::new(code.to_owned());
    let slot = state.vault.clone();
    let name2 = name.to_owned();
    let unlocked = tauri::async_runtime::spawn_blocking(move || -> CmdResult<Option<Uuid>> {
        let mut guard = slot.lock();
        let open = guard
            .as_mut()
            .filter(|o| o.name == name2)
            .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "another vault was selected"))?;
        // Already open: the code was not checked, so it proves nothing (it must not stand in
        // for the proof a new master password needs).
        if !open.vault.is_locked() {
            return Ok(None);
        }
        open.vault
            .unlock_with_recovery_code(&code)
            .map_err(recovery_code_error)?;
        Ok(Some(open.vault.vault_id()))
    })
    .await
    .map_err(join_err)??;
    let Some(vault_id) = unlocked else {
        return Ok(());
    };
    *state.recovered.lock() = Some(name.to_owned());
    record_opened(app, state, name, vault_id);
    Ok(())
}

async fn unlock_with(
    app: &tauri::AppHandle,
    state: &AppState,
    name: &str,
    request: Method,
) -> CmdResult<()> {
    select(app, state, name).await?;
    let snap = {
        let guard = state.vault.lock();
        let open = guard
            .as_ref()
            .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "no vault is open"))?;
        if !open.vault.is_locked() {
            return Ok(());
        }
        Snapshot::of(&open.name, &open.vault)
    };
    let vault_id = snap.vault_id;
    let slot = state.vault.clone();
    let name2 = name.to_owned();
    match &request {
        Method::Ui(r) if snap.is_session_pin(r) => {
            let pin = request_pin(r);
            let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let done2 = done.clone();
            session_pin_attempt(state, snap.key(), move |wrap| {
                {
                    let mut guard = slot.lock();
                    let v = same_vault(&mut guard, &name2, vault_id)?;
                    if !v.is_locked() {
                        return Ok(None);
                    }
                    // As `Vault::unlock_quick` checks before Argon2id.
                    if !v.accepts_quick(&wrap) {
                        return Ok(Some(Err(VaultError::NoSuchUnlockMethod)));
                    }
                }
                // Argon2id without the vault lock, which every other command waits for.
                let opened = match vault::OpenedKey::from_quick(&wrap, pin.as_bytes()) {
                    Ok(o) => o,
                    Err(e) => return Ok(Some(Err(e))),
                };
                let mut guard = slot.lock();
                let v = same_vault(&mut guard, &name2, vault_id)?;
                if !v.is_locked() {
                    return Ok(None);
                }
                let result = v.unlock_opened(opened, &SlotSecret::default()).map(drop);
                done2.store(result.is_ok(), Ordering::SeqCst);
                Ok(Some(result))
            })
            .await?;
            if !done.load(Ordering::SeqCst) {
                return Ok(());
            }
        }
        _ => {
            let inputs = gather(state, &snap, &request).await?;
            let slots = snap.slots;
            let unlocked = tauri::async_runtime::spawn_blocking(move || -> CmdResult<bool> {
                let ks = platform::key_store();
                // Argon2id before taking the vault lock, which every other command waits for.
                let opened = unlock::open_detached(vault_id, &slots, &inputs)
                    .transpose()
                    .map_err(CmdError::from)?;
                let mut guard = slot.lock();
                let open = guard
                    .as_mut()
                    .filter(|o| o.name == name2 && o.vault.vault_id() == vault_id)
                    .ok_or_else(|| {
                        CmdError::new(ErrorCode::NoVault, "another vault was selected")
                    })?;
                // Opened in the meantime: these inputs were not checked.
                if !open.vault.is_locked() {
                    return Ok(false);
                }
                match opened {
                    Some(opened) => {
                        unlock::apply_opened(&mut open.vault, opened, &inputs, ks.as_ref())?;
                    }
                    None => unlock::apply_unlock(&mut open.vault, &inputs, ks.as_ref())?,
                }
                if let Err(e) = unlock::migrate_pin(&mut open.vault, &inputs, ks.as_ref()) {
                    tracing::warn!(error = %e, "could not turn the PIN into a session PIN");
                }
                Ok(true)
            })
            .await
            .map_err(join_err)??;
            if !unlocked {
                return Ok(());
            }
        }
    }
    record_opened_by(app, state, name, vault_id, matches!(request, Method::Auto));
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        crate::commands::forwarding::autostart(&app2).await;
    });
    Ok(())
}

/// The vault in the slot, if it is still vault `name` with id `vault_id`.
fn same_vault<'a>(
    slot: &'a mut Option<OpenVault>,
    name: &str,
    vault_id: Uuid,
) -> CmdResult<&'a mut Vault> {
    slot.as_mut()
        .filter(|o| o.name == name && o.vault.vault_id() == vault_id)
        .map(|o| &mut o.vault)
        .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "another vault was selected"))
}

/// Opens (selecting it if needed) and unlocks vault `name` with one of its unlock methods.
#[tauri::command]
#[specta::specta]
pub async fn vault_unlock(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
    request: UnlockRequest,
) -> CmdResult<VaultStatus> {
    match &request {
        UnlockRequest::RecoveryCode { code } => {
            unlock_with_recovery_code(&app, &state, &name, code).await?;
        }
        UnlockRequest::AutoUnlock => {
            if state.update_registry(|r| r.locked_by_hand(&name))? {
                return Err(CmdError::new(
                    ErrorCode::Authentication,
                    "this vault was locked by hand: unlock it with another method",
                ));
            }
            unlock_with(&app, &state, &name, Method::Auto).await?;
        }
        _ => unlock_with(&app, &state, &name, Method::Ui(request)).await?,
    }
    status(&state).await
}

/// Deletes vault `name` from this device, after the user proves with `request` that they can
/// open it (any of its unlock methods; a recovery code is used up, like the vault). The proof
/// runs on a separate handle of the file, so a wrong answer leaves the open vault as it is.
/// Its key-store entries, Windows Hello / Secure Enclave keys, session logs and local Git
/// sync copies go with it. Other devices keep their copies of the vault.
#[tauri::command]
#[specta::specta]
pub async fn vault_delete(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
    request: UnlockRequest,
) -> CmdResult<VaultStatus> {
    let path = state.vault_path(&name)?;
    if !path.exists() {
        return Err(CmdError::not_found(format!("no vault named {name}")));
    }
    let mut check = Vault::open(&path)?;
    let snap = Snapshot::of(&name, &check);
    let vault_id = snap.vault_id;
    if snap.is_session_pin(&request) {
        let pin = request_pin(&request);
        let shared = std::sync::Arc::new(parking_lot::Mutex::new(check));
        let handle = shared.clone();
        session_pin_attempt(&state, snap.key(), move |wrap| {
            Ok(Some(handle.lock().unlock_quick(&wrap, pin.as_bytes())))
        })
        .await?;
        check = std::sync::Arc::into_inner(shared)
            .ok_or_else(|| CmdError::internal("the vault handle is still in use"))?
            .into_inner();
    }
    let inputs = match &request {
        _ if !check.is_locked() => None,
        UnlockRequest::RecoveryCode { .. } => None,
        r => Some(gather(&state, &snap, &Method::Ui(r.clone())).await?),
    };
    let (check, logs, targets) = tauri::async_runtime::spawn_blocking(move || {
        match (&request, &inputs) {
            _ if !check.is_locked() => {}
            (UnlockRequest::RecoveryCode { code }, _) => {
                check
                    .unlock_with_recovery_code(code)
                    .map_err(recovery_code_error)?;
            }
            (_, Some(inputs)) => {
                unlock::apply_unlock(&mut check, inputs, platform::key_store().as_ref())?;
            }
            (_, None) => return Err(CmdError::internal("missing unlock inputs")),
        }
        let logs: Vec<String> = crate::commands::logs::load_index(&check)
            .map(|i| i.logs.iter().map(|m| m.id.0.to_string()).collect())
            .unwrap_or_default();
        let targets = crate::commands::sync::target_ids(&check);
        check.lock();
        Ok::<_, CmdError>((check, logs, targets))
    })
    .await
    .map_err(join_err)?
    .inspect_err(|_| {
        // A failed proof counts against the open handle's PIN limit too (it is stored in
        // the file): show the current count.
        if let Some(open) = state.vault.lock().as_mut().filter(|o| o.name == name) {
            let _ = open.vault.refresh();
        }
    })?;
    // The slots as they are now (a PIN that was just reset, a re-keyed legacy slot).
    let slots = check.slots().to_vec();
    drop(check);

    // From here on nothing may open the vault again: locking it emits VAULT_LOCKED, and the
    // UI's status request would otherwise reopen it as the preferred vault, keeping a handle
    // on the file that Windows then cannot delete.
    let _deleting = Deleting::new(&state, &name);
    if state.vault.lock().as_ref().is_some_and(|o| o.name == name) {
        close_current(&app, &state).await;
    }
    {
        let mut open = state.vault.lock();
        if open.as_ref().is_some_and(|o| o.name == name) {
            *open = None;
        }
    }
    let ks = platform::key_store();
    let device = platform::device();
    for slot in &slots {
        if unlock::forget_slot(slot, vault_id, ks.as_ref()) {
            let _ = device.remove(&slot.meta).await;
        }
    }
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut p = path.clone().into_os_string();
        p.push(suffix);
        // Only the vault file itself must go; SQLite's side files may not exist.
        if let Err(e) = remove_with_retry(std::path::Path::new(&p)).await
            && suffix.is_empty()
        {
            return Err(e.into());
        }
    }
    let logs_dir = crate::commands::logs::logs_dir(&state);
    for id in logs {
        let _ = std::fs::remove_file(logs_dir.join(format!("{id}.sshlog")));
    }
    for id in targets {
        if let Ok(dir) = crate::sync_git::repo_dir(&state.data_dir, &id)
            && dir.exists()
        {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    state.sessions.lock().remove(&(name.clone(), vault_id));
    crate::agent::forget_vault(&app, vault_id);
    if state.recovered.lock().as_deref() == Some(name.as_str()) {
        *state.recovered.lock() = None;
    }
    state.update_registry(|_| ())?;
    status(&state).await
}

/// Marks a vault as being deleted for as long as it lives (see [`AppState::deleting`]).
struct Deleting<'a> {
    state: &'a AppState,
    name: String,
}

impl<'a> Deleting<'a> {
    fn new(state: &'a AppState, name: &str) -> Self {
        state.deleting.lock().insert(name.to_owned());
        Self {
            state,
            name: name.to_owned(),
        }
    }
}

impl Drop for Deleting<'_> {
    fn drop(&mut self) {
        self.state.deleting.lock().remove(&self.name);
    }
}

/// Removes a file, retrying for a moment while Windows reports it in use (a handle that is
/// just being closed, a virus scanner or the search indexer). A missing file is success.
async fn remove_with_retry(path: &std::path::Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match std::fs::remove_file(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e)
                if attempt < 20
                    && matches!(
                        e.kind(),
                        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ResourceBusy
                    ) =>
            {
                attempt += 1;
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            Err(e) => return Err(e),
        }
    }
}

/// Emitted after the core locks the vault on its own (e.g. when the computer sleeps).
pub const VAULT_LOCKED: &str = "vault://locked";

/// Locks the open vault like [`lock_inner`]. Locked by hand, it will not auto-unlock again
/// (not even after a restart) until it is unlocked with another method; locked automatically,
/// the lock screen offers auto-unlock as a button.
pub async fn lock_vault(app: &tauri::AppHandle, reason: LockReason) {
    use tauri::Manager;
    let state = app.state::<AppState>();
    let name = state.vault.lock().as_ref().map(|o| o.name.clone());
    if let (Some(name), LockReason::Manual) = (name, reason)
        && let Err(e) = state.update_registry(|r| r.lock_by_hand(&name))
    {
        tracing::warn!(error = %e, "could not record the manual lock");
    }
    lock_inner(app).await;
}

/// Closes sessions, forwards and connections, then locks the open vault and wipes decrypted
/// data from memory.
async fn lock_inner(app: &tauri::AppHandle) {
    use tauri::{Emitter as _, Manager};
    app.state::<crate::sessions::SessionManager>().close_all();
    app.state::<crate::commands::runbooks::RunbookManager>()
        .cancel_all();
    app.state::<crate::commands::forwarding::ForwardManager>()
        .stop_all()
        .await;
    app.state::<crate::commands::ports::PortsState>()
        .clear()
        .await;
    app.state::<crate::net::ConnectionPool>().close_all().await;
    crate::agent::vault_locked(app);
    app.state::<crate::commands::files::FilesState>()
        .reset()
        .await;
    app.state::<crate::commands::containers::ContainersState>()
        .reset();
    app.state::<crate::commands::editor::EditorState>().reset();
    app.state::<crate::commands::archive::ArchiveState>()
        .reset();
    app.state::<crate::media::MediaState>().reset();
    app.state::<crate::lsp::LspState>().stop_all();
    app.state::<crate::commands::complete::CompletionState>()
        .clear();
    crate::commands::keys::forget_picked_on_lock();
    {
        let state = app.state::<AppState>();
        let mut slot = state.vault.lock();
        if let Some(open) = slot.as_mut() {
            open.vault.lock();
        }
        // Sync has borrowed the vault (the slot may be empty, or hold a locked handle the lock
        // screen opened meanwhile): it is locked when it comes back.
        if slot.is_none()
            || state
                .sync_borrowed
                .load(std::sync::atomic::Ordering::SeqCst)
        {
            state
                .lock_pending
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
    // Until a new password is set, the next unlock needs a recovery code again anyway.
    *app.state::<AppState>().recovered.lock() = None;
    let _ = app.emit(VAULT_LOCKED, ());
}

/// Locks the open vault and wipes decrypted data from memory.
#[tauri::command]
#[specta::specta]
pub async fn vault_lock(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    reason: LockReason,
) -> CmdResult<VaultStatus> {
    lock_vault(&app, reason).await;
    status(&state).await
}

// ----- managing unlock methods ---------------------------------------------------------------

/// Snapshot of the unlocked vault's slots.
fn unlocked_slots(state: &AppState) -> CmdResult<(Vec<Slot>, Uuid)> {
    state.with_vault(|v| Ok((v.slots().to_vec(), v.vault_id())))
}

/// Checks `proof` that the user can open the open, unlocked vault (any of its unlock methods;
/// a recovery code is used up) before a change that adds a way in. Prompts for Windows Hello,
/// Touch ID or a security key if the proof needs one.
pub(crate) async fn prove(state: &AppState, proof: Option<UnlockRequest>) -> CmdResult<()> {
    let proof = proof
        .ok_or_else(|| CmdError::invalid("confirm with one of the vault's unlock methods first"))?;
    let snap = {
        let guard = state.vault.lock();
        let open = guard
            .as_ref()
            .filter(|o| !o.vault.is_locked())
            .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
        Snapshot::of(&open.name, &open.vault)
    };
    // Device unlock through the system key store (Linux, iOS, Android) asks nothing: like
    // auto-unlock, it would let anyone at an unlocked app confirm.
    if matches!(proof, UnlockRequest::Device)
        && snap.slots.iter().any(|s| {
            s.kind == SlotKind::Device
                && unlock::meta_str(&s.meta, "type").ok() == Some(vault::KEY_STORE_DEVICE)
        })
    {
        return Err(CmdError::invalid(
            "device unlock through the system key store asks nothing, so it cannot confirm \
             this; use another unlock method",
        ));
    }
    let vault_id = snap.vault_id;
    let slot = state.vault.clone();
    if snap.is_session_pin(&proof) {
        let pin = request_pin(&proof);
        return session_pin_attempt(state, snap.key(), move |wrap| {
            let guard = slot.lock();
            let open = guard
                .as_ref()
                .filter(|o| !o.vault.is_locked() && o.vault.vault_id() == vault_id)
                .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
            Ok(Some(open.vault.prove_quick(&wrap, pin.as_bytes())))
        })
        .await;
    }
    let inputs = match &proof {
        UnlockRequest::RecoveryCode { .. } => None,
        r => Some(gather(state, &snap, &Method::Ui(r.clone())).await?),
    };
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        let mut guard = slot.lock();
        let open = guard
            .as_mut()
            .filter(|o| !o.vault.is_locked() && o.vault.vault_id() == vault_id)
            .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
        match (&proof, &inputs) {
            (UnlockRequest::RecoveryCode { code }, _) => open
                .vault
                .prove_with_recovery_code(code)
                .map(drop)
                .map_err(recovery_code_error),
            (_, Some(inputs)) => {
                unlock::apply_proof(&mut open.vault, inputs, platform::key_store().as_ref())
            }
            (_, None) => Err(CmdError::internal("missing unlock inputs")),
        }
    })
    .await
    .map_err(join_err)?
}

/// Adds `prepared` under the lock (replacing `replace`), off the async executor.
async fn add(state: &AppState, prepared: Prepared, replace: Vec<Uuid>) -> CmdResult<()> {
    let slot = state.vault.clone();
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        let ks = platform::key_store();
        let locked = || CmdError::new(ErrorCode::Locked, "the vault is locked");
        let sealer = slot
            .lock()
            .as_ref()
            .filter(|o| !o.vault.is_locked())
            .map(|o| o.vault.sealer());
        // Sealed without the vault lock: a password or PIN slot runs Argon2id.
        let sealed = match sealer.ok_or_else(locked).and_then(|s| {
            s.and_then(|s| s.seal(&prepared.as_new()))
                .map_err(CmdError::from)
        }) {
            Ok(sealed) => sealed,
            Err(e) => {
                prepared.discard(ks.as_ref());
                return Err(e);
            }
        };
        let mut guard = slot.lock();
        let Some(open) = guard.as_mut().filter(|o| !o.vault.is_locked()) else {
            prepared.discard(ks.as_ref());
            return Err(locked());
        };
        unlock::apply_add_sealed(&mut open.vault, sealed, &prepared, &replace, ks.as_ref())?;
        Ok(())
    })
    .await
    .map_err(join_err)?
}

/// Removes slots under the lock and deletes their device credentials afterwards.
async fn remove(state: &AppState, ids: Vec<Uuid>) -> CmdResult<()> {
    let removed = state.with_vault(|v| {
        let ks = platform::key_store();
        let mut out = Vec::new();
        for id in ids {
            out.push(unlock::apply_remove(v, id, ks.as_ref())?);
        }
        Ok(out)
    })?;
    let device = platform::device();
    for s in removed.iter().filter(|s| s.kind == SlotKind::Device) {
        let _ = device.remove(&s.meta).await;
    }
    Ok(())
}

fn ids_of(slots: &[Slot], kind: SlotKind) -> Vec<Uuid> {
    slots
        .iter()
        .filter(|s| s.kind == kind)
        .map(|s| s.id)
        .collect()
}

/// Sets or changes the master password of the open vault, after `proof` that the user can
/// open it. Right after an unlock with a recovery code no proof is needed: the code was it.
#[tauri::command]
#[specta::specta]
pub async fn vault_set_password(
    state: State<'_, AppState>,
    password: String,
    proof: Option<UnlockRequest>,
) -> CmdResult<VaultStatus> {
    let password = Zeroizing::new(password);
    if password.chars().count() < 8 {
        return Err(CmdError::invalid(
            "the master password must have at least 8 characters",
        ));
    }
    let (slots, _) = unlocked_slots(&state)?;
    let combined = ids_of(&slots, SlotKind::PasswordPasskey);
    let active = state.vault.lock().as_ref().map(|o| o.name.clone());
    let recovering = active.is_some() && *state.recovered.lock() == active;
    if !combined.is_empty() && !recovering {
        return Err(CmdError::invalid(
            "two-factor unlock is on: turn it off to change the master password, then turn it on again",
        ));
    }
    if !recovering {
        prove(&state, proof).await?;
    }
    let kdf = kdf()?;
    if combined.is_empty() {
        let slot = state.vault.clone();
        tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
            let no_vault = || CmdError::new(ErrorCode::NoVault, "no vault is open");
            let sealer = slot.lock().as_ref().ok_or_else(no_vault)?.vault.sealer()?;
            // Argon2id without the vault lock, which every other command waits for.
            let sealed = sealer.seal(&vault::NewSlot::password(password.as_bytes(), kdf))?;
            let mut guard = slot.lock();
            let open = guard.as_mut().ok_or_else(no_vault)?;
            open.vault.set_password_sealed(sealed)?;
            Ok(())
        })
        .await
        .map_err(join_err)??;
    } else {
        // After a recovery the security key may be lost: the new password replaces
        // two-factor unlock, which can be turned on again in Settings.
        let prepared = Prepared {
            kind: SlotKind::Password,
            label: String::new(),
            meta: serde_json::Value::Null,
            kdf: Some(kdf),
            password: Some(Zeroizing::new(password.as_bytes().to_vec())),
            factor: None,
            account: None,
            tpm_key: None,
        };
        add(&state, prepared, combined).await?;
    }
    if recovering {
        *state.recovered.lock() = None;
    }
    status(&state).await
}

/// Removes the master password (only allowed when another unlock method remains).
#[tauri::command]
#[specta::specta]
pub async fn vault_remove_password(state: State<'_, AppState>) -> CmdResult<VaultStatus> {
    let (slots, _) = unlocked_slots(&state)?;
    remove(&state, ids_of(&slots, SlotKind::Password)).await?;
    status(&state).await
}

/// Turns device unlock (Windows Hello, Touch ID, or the key store) on or off. On (also a
/// re-enrollment) needs `proof` that the user can open the vault.
#[tauri::command]
#[specta::specta]
pub async fn vault_set_device_unlock(
    state: State<'_, AppState>,
    enabled: bool,
    proof: Option<UnlockRequest>,
) -> CmdResult<VaultStatus> {
    let (slots, _) = unlocked_slots(&state)?;
    let existing = ids_of(&slots, SlotKind::Device);
    if enabled {
        prove(&state, proof).await?;
        let name = state
            .vault
            .lock()
            .as_ref()
            .map(|o| o.name.clone())
            .unwrap_or_default();
        let device = platform::device();
        let prepared = unlock::prepare_device(device.as_ref(), &name).await?;
        let meta = prepared.meta.clone();
        if let Err(e) = add(&state, prepared, Vec::new()).await {
            let _ = device.remove(&meta).await;
            return Err(e);
        }
        // A re-enrollment replaces the previous device slot.
        if !existing.is_empty() {
            remove(&state, existing).await?;
        }
    } else {
        remove(&state, existing).await?;
    }
    status(&state).await
}

/// Sets or changes (`Some`, after `proof` that the user can open the vault) or removes
/// (`None`) the PIN of this device.
#[tauri::command]
#[specta::specta]
pub async fn vault_set_pin(
    state: State<'_, AppState>,
    pin: Option<String>,
    proof: Option<UnlockRequest>,
) -> CmdResult<VaultStatus> {
    let pin = pin.map(Zeroizing::new);
    let (slots, vault_id) = unlocked_slots(&state)?;
    let existing = ids_of(&slots, SlotKind::Pin);
    let session_bound = state.with_vault(|v| Ok(v.session_bound()))?;
    match pin {
        Some(pin) if session_bound => {
            unlock::check_pin(&pin)?;
            prove(&state, proof).await?;
            let slot = state.vault.clone();
            let wrap = tauri::async_runtime::spawn_blocking(move || -> CmdResult<_> {
                let kdf = unlock::pin_kdf()?;
                let mut guard = slot.lock();
                let open = guard
                    .as_mut()
                    .filter(|o| !o.vault.is_locked() && o.vault.vault_id() == vault_id)
                    .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
                Ok(open.vault.set_quick_pin(pin.as_bytes(), kdf)?)
            })
            .await
            .map_err(join_err)??;
            {
                let name = state
                    .vault
                    .lock()
                    .as_ref()
                    .map(|o| o.name.clone())
                    .unwrap_or_default();
                let mut sessions = state.sessions.lock();
                let session = sessions.entry((name, vault_id)).or_default();
                session.pin = Some(wrap);
                session.failures = 0;
            }
            // A stored PIN of this vault is replaced.
            remove(&state, existing).await?;
        }
        Some(pin) => {
            // Before the proof, so a bad PIN does not use up a recovery code.
            unlock::check_pin(&pin)?;
            prove(&state, proof).await?;
            let old: Vec<Slot> = slots
                .iter()
                .filter(|s| s.kind == SlotKind::Pin)
                .cloned()
                .collect();
            let prepared = tauri::async_runtime::spawn_blocking(move || {
                unlock::prepare_pin(platform::key_store().as_ref(), vault_id, &pin)
            })
            .await
            .map_err(join_err)??;
            add(&state, prepared, existing).await?;
            // The replaced slot's device secret is no longer needed.
            let ks = platform::key_store();
            for s in old {
                let _ = unlock::forget_secret(&s, vault_id, ks.as_ref());
            }
            // Nor is a session PIN.
            forget_session_pin(&state)?;
        }
        None => {
            remove(&state, existing).await?;
            forget_session_pin(&state)?;
        }
    }
    status(&state).await
}

/// Removes the session PIN of the open, unlocked vault, in the file and in memory.
fn forget_session_pin(state: &AppState) -> CmdResult<()> {
    let key = {
        let mut guard = state.vault.lock();
        let open = guard
            .as_mut()
            .filter(|o| !o.vault.is_locked())
            .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
        open.vault.remove_quick_pin()?;
        (open.name.clone(), open.vault.vault_id())
    };
    if let Some(s) = state.sessions.lock().get_mut(&key) {
        s.pin = None;
        s.failures = 0;
    }
    Ok(())
}

/// Ties PIN and device unlock to Termwire's session on this device (`enabled`), or lets them
/// open the vault right after a restart, which needs `proof` that the user can open the
/// vault (it widens what opens it). Switching removes the PIN, which is stored differently in
/// the two modes: set it again afterwards.
#[tauri::command]
#[specta::specta]
pub async fn vault_set_session_unlock(
    state: State<'_, AppState>,
    enabled: bool,
    proof: Option<UnlockRequest>,
) -> CmdResult<VaultStatus> {
    if !enabled {
        prove(&state, proof).await?;
    }
    let (slots, _) = unlocked_slots(&state)?;
    state.with_vault(|v| Ok(v.set_session_bound(enabled)?))?;
    if enabled {
        remove(&state, ids_of(&slots, SlotKind::Pin)).await?;
    } else {
        forget_session_pin(&state)?;
    }
    status(&state).await
}

/// Registers a passkey / security key that unlocks the vault on its own, after `proof` that
/// the user can open the vault. `pin` is the security key's PIN, where the app asks for it.
#[tauri::command]
#[specta::specta]
pub async fn vault_add_passkey(
    state: State<'_, AppState>,
    label: String,
    pin: Option<String>,
    proof: UnlockRequest,
) -> CmdResult<VaultStatus> {
    let pin = pin.map(Zeroizing::new);
    prove(&state, Some(proof)).await?;
    let label = if label.trim().is_empty() {
        "Security key".to_owned()
    } else {
        label.trim().to_owned()
    };
    let prepared = unlock::prepare_passkey(
        platform::passkeys().as_ref(),
        &label,
        pin.as_deref().map(String::as_str),
        None,
    )
    .await?;
    add(&state, prepared, Vec::new()).await?;
    status(&state).await
}

/// Removes one unlock method by slot id (passkeys, two-factor keys, ...).
#[tauri::command]
#[specta::specta]
pub async fn vault_remove_unlock_method(
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<VaultStatus> {
    let id = Uuid::parse_str(&id).map_err(|_| CmdError::invalid("bad unlock method id"))?;
    remove(&state, vec![id]).await?;
    status(&state).await
}

/// Creates a new set of recovery codes (replacing any earlier set), after `proof` that the
/// user can open the vault, and returns them. They are shown once: the vault keeps only their
/// wraps.
#[tauri::command]
#[specta::specta]
pub async fn vault_new_recovery_codes(
    state: State<'_, AppState>,
    proof: UnlockRequest,
) -> CmdResult<Vec<String>> {
    prove(&state, Some(proof)).await?;
    let slot = state.vault.clone();
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<Vec<String>> {
        let mut guard = slot.lock();
        let open = guard
            .as_mut()
            .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "no vault is open"))?;
        let codes = open.vault.new_recovery_codes()?;
        Ok(codes.iter().map(|c| c.as_str().to_owned()).collect())
    })
    .await
    .map_err(join_err)?
}

/// Saves recovery codes the user was just shown to a text file the user picks in the system
/// save dialog, which asks before it replaces a file. Only well-formed codes are accepted and
/// the file holds nothing else. Returns `false` if the dialog was cancelled.
#[tauri::command]
#[specta::specta]
pub async fn vault_save_recovery_codes(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    codes: Vec<String>,
) -> CmdResult<bool> {
    let codes: Vec<Zeroizing<String>> = codes.into_iter().map(Zeroizing::new).collect();
    let name = state
        .vault
        .lock()
        .as_ref()
        .filter(|o| !o.vault.is_locked())
        .map(|o| o.name.clone())
        .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
    if codes.is_empty()
        || codes.len() > vault::RECOVERY_CODE_COUNT
        || codes
            .iter()
            .any(|c| vault::recovery::normalize_code(c).is_none())
    {
        return Err(CmdError::invalid("not a set of recovery codes"));
    }
    use std::fmt::Write as _;
    // Sized up front, so growing it leaves no copies of the codes behind.
    let mut text = Zeroizing::new(String::with_capacity(1024));
    let _ = write!(
        text,
        "Termwire recovery codes for the vault \"{name}\"\n\n\
         Each code opens the vault once, without the master password or a security key.\n\
         Keep this file somewhere safe and offline, or print it and delete it.\n\n"
    );
    for (i, c) in codes.iter().enumerate() {
        let _ = writeln!(text, "{:>2}. {}", i + 1, c.as_str());
    }

    use tauri_plugin_dialog::DialogExt as _;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let dialog = window
        .dialog()
        .file()
        .set_file_name(format!("termwire-recovery-codes-{name}.txt"))
        .add_filter("Text", &["txt"]);
    #[cfg(desktop)]
    let dialog = dialog.set_parent(&window);
    dialog.save_file(move |picked| {
        let _ = tx.send(picked);
    });
    let Some(picked) = rx.await.map_err(join_err)? else {
        return Ok(false);
    };
    let path = picked
        .into_path()
        .map_err(|e| CmdError::invalid(format!("cannot save the file there: {e}")))?;
    tauri::async_runtime::spawn_blocking(move || write_private(&path, text.as_bytes()))
        .await
        .map_err(join_err)??;
    Ok(true)
}

/// Writes `data` to `path`, which the user chose (and agreed to replace) in the save dialog.
/// A new file is readable only by the user.
fn write_private(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(data)?;
    file.sync_all()
}

/// Removes every recovery code of the open vault.
#[tauri::command]
#[specta::specta]
pub async fn vault_remove_recovery_codes(state: State<'_, AppState>) -> CmdResult<VaultStatus> {
    state.with_vault(|v| Ok(v.remove_recovery_codes()?))?;
    status(&state).await
}

/// Two-factor unlock (master password **and** a security key).
///
/// * `enabled`: registers a security key and replaces the password-only slot by a combined
///   one (or adds another key when two-factor unlock is already on). The password is
///   checked against the password-only slot when there is one.
/// * not `enabled`: replaces every combined slot by a password-only slot with `password`.
///
/// Both add a way in, so they need fresh `proof` that the user can open the vault, except
/// when turning it on with a password-only slot: then `password` is checked against it.
#[tauri::command]
#[specta::specta]
pub async fn vault_set_two_factor(
    state: State<'_, AppState>,
    enabled: bool,
    password: String,
    label: String,
    pin: Option<String>,
    proof: Option<UnlockRequest>,
) -> CmdResult<VaultStatus> {
    let password = Zeroizing::new(password);
    let pin = pin.map(Zeroizing::new);
    if password.chars().count() < 8 {
        return Err(CmdError::invalid(
            "the master password must have at least 8 characters",
        ));
    }
    let (slots, _) = unlocked_slots(&state)?;
    let password_only = ids_of(&slots, SlotKind::Password);
    let combined = ids_of(&slots, SlotKind::PasswordPasskey);
    let kdf = kdf()?;
    if enabled {
        if let Some(id) = password_only.first() {
            let id = *id;
            let pw = password.clone();
            let slot = state.vault.clone();
            tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
                let guard = slot.lock();
                let open = guard
                    .as_ref()
                    .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "no vault is open"))?;
                open.vault
                    .verify_slot(id, &SlotSecret::password(pw.as_bytes()))
                    .map_err(|_| {
                        CmdError::new(ErrorCode::Authentication, "the master password is wrong")
                    })
            })
            .await
            .map_err(join_err)??;
        } else if combined.is_empty() {
            return Err(CmdError::invalid(
                "set a master password first: two-factor unlock combines it with a security key",
            ));
        } else {
            // Another key for two-factor unlock: nothing to check `password` against without
            // a key, so the user proves they can open the vault first.
            prove(&state, proof).await?;
        }
        let label = if label.trim().is_empty() {
            "Security key".to_owned()
        } else {
            label.trim().to_owned()
        };
        let prepared = unlock::prepare_passkey(
            platform::passkeys().as_ref(),
            &label,
            pin.as_deref().map(String::as_str),
            Some((&password, kdf)),
        )
        .await?;
        add(&state, prepared, password_only).await?;
    } else {
        if combined.is_empty() {
            return status(&state).await;
        }
        // The password alone will open the vault: a new way in.
        prove(&state, proof).await?;
        let prepared = Prepared {
            kind: SlotKind::Password,
            label: String::new(),
            meta: serde_json::Value::Null,
            kdf: Some(kdf),
            password: Some(Zeroizing::new(password.as_bytes().to_vec())),
            factor: None,
            account: None,
            tpm_key: None,
        };
        add(&state, prepared, combined).await?;
    }
    status(&state).await
}

/// What rotating the vault key did.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RotationResult {
    pub status: VaultStatus,
    /// The new recovery codes (the old ones no longer work), to show once; empty if the vault
    /// had none.
    pub recovery_codes: Vec<String>,
    /// Session logs that could not be re-encrypted and can no longer be opened.
    pub logs_lost: u32,
}

/// Rotates the vault key of the open vault after checking its master password, which stays.
/// Afterwards nothing that held the old key — a removed password or security key, a used
/// recovery code, a former paired device, an export — can decrypt the vault's data. The vault
/// gets a new id: other devices must be paired again, and sync starts afresh in the storage.
/// Kept: the master password, auto-unlock (with a new key), the session PIN and a new set of
/// recovery codes if it had any. Everything else (device unlock, security keys, a stored
/// PIN) is removed and can be set up again.
#[tauri::command]
#[specta::specta]
pub async fn vault_rotate_key(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    password: String,
) -> CmdResult<RotationResult> {
    use tauri::Manager as _;
    let password = Zeroizing::new(password);
    if app.state::<crate::sessions::SessionManager>().count() > 0 {
        return Err(CmdError::invalid(
            "close all sessions first: their logs are being written with the current key",
        ));
    }
    let (name, snap) = {
        let guard = state.vault.lock();
        let open = guard
            .as_ref()
            .filter(|o| !o.vault.is_locked())
            .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
        (open.name.clone(), Snapshot::of(&open.name, &open.vault))
    };
    let password_slot = snap
        .slots
        .iter()
        .find(|s| s.kind == SlotKind::Password)
        .ok_or_else(|| {
            CmdError::invalid(
                "rotating the vault key needs a master password: set one first (with two-factor unlock on, turn it off first)",
            )
        })?
        .id;
    let recovery_codes = snap.slots.iter().any(|s| s.kind == SlotKind::RecoveryCode);
    let auto_unlock = snap.slots.iter().any(|s| s.kind == SlotKind::AutoUnlock);
    let new_id = Uuid::new_v4();
    let kdf = kdf()?;
    let slot = state.vault.clone();
    let vault_id = snap.vault_id;
    let app2 = app.clone();
    let (rotated, logs, keys) = tauri::async_runtime::spawn_blocking(move || {
        let ks = platform::key_store();
        let mut guard = slot.lock();
        let open = guard
            .as_mut()
            .filter(|o| !o.vault.is_locked() && o.vault.vault_id() == vault_id)
            .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
        // Again under the vault lock: a session started since would log with the old key.
        if app2.state::<crate::sessions::SessionManager>().count() > 0
            || !app2
                .state::<crate::commands::logs::LogState>()
                .recording()
                .is_empty()
        {
            return Err(CmdError::invalid(
                "close all sessions first: their logs are being written with the current key",
            ));
        }
        open.vault
            .verify_slot(password_slot, &SlotSecret::password(password.as_bytes()))
            .map_err(|e| match e {
                VaultError::Authentication => {
                    CmdError::new(ErrorCode::Authentication, "wrong master password")
                }
                e => e.into(),
            })?;
        // An unreadable index stops the rotation: its logs would be lost unnoticed.
        let logs: Vec<session_log::LogId> = crate::commands::logs::load_index_strict(&open.vault)?
            .logs
            .iter()
            .map(|m| m.id)
            .collect();
        let old_key = open
            .vault
            .derive_subkey(crate::commands::logs::LOG_KEY_PURPOSE)?;
        let auto = if auto_unlock {
            Some(unlock::prepare_auto_unlock(ks.as_ref(), new_id)?)
        } else {
            None
        };
        let mut keep = vec![vault::NewSlot::password(password.as_bytes(), kdf)];
        keep.extend(auto.as_ref().map(Prepared::as_new));
        // Per-device sync state belongs to the old id.
        let sync_state = format!("{}:{}", vault::SETTINGS_KIND, sync::STATE_SETTINGS_PREFIX);
        let rotated = open
            .vault
            .rotate_key(new_id, &keep, recovery_codes, &|r| {
                r.starts_with(&sync_state)
            })
            .inspect_err(|_| {
                if let Some(p) = &auto {
                    p.discard(ks.as_ref());
                }
            })?;
        let new_key = open
            .vault
            .derive_subkey(crate::commands::logs::LOG_KEY_PURPOSE)?;
        Ok::<_, CmdError>((rotated, logs, (old_key, new_key)))
    })
    .await
    .map_err(join_err)??;

    // Session logs: re-encrypted under the new key's log subkey.
    let logs_dir = crate::commands::logs::logs_dir(&state);
    let logs_lost = tauri::async_runtime::spawn_blocking(move || {
        let (old, new) = keys;
        logs.into_iter()
            .filter(|id| !rekey_log(&logs_dir, *id, &old, &new))
            .count() as u32
    })
    .await
    .map_err(join_err)?;

    // What the old slots kept outside the file: key-store entries, TPM keys, Windows Hello
    // and Secure Enclave keys.
    let ks = platform::key_store();
    let device = platform::device();
    for s in &rotated.removed {
        if unlock::forget_slot(s, rotated.old_vault_id, ks.as_ref()) {
            let _ = device.remove(&s.meta).await;
        }
    }
    state
        .sessions
        .lock()
        .remove(&(name.clone(), rotated.old_vault_id));
    // The vault has a new id: the device's record of agent access moves to it.
    crate::agent::forget_vault(&app, rotated.old_vault_id);
    record_opened(&app, &state, &name, new_id);
    Ok(RotationResult {
        status: status(&state).await?,
        recovery_codes: rotated
            .recovery_codes
            .iter()
            .map(|c| c.as_str().to_owned())
            .collect(),
        logs_lost,
    })
}

/// Re-encrypts session log `id` from `old` to `new` in place (through a temporary file).
/// Returns whether the log is readable with `new` afterwards (a missing file counts as fine).
fn rekey_log(
    dir: &std::path::Path,
    id: session_log::LogId,
    old: &vault::SymmetricKey,
    new: &vault::SymmetricKey,
) -> bool {
    let path = dir.join(format!("{}.sshlog", id.0));
    if !path.exists() {
        return true;
    }
    let tmp = path.with_extension("sshlog.rekey");
    let result = (|| -> Result<(), session_log::LogError> {
        let src = std::io::BufReader::new(std::fs::File::open(&path)?);
        let mut dst = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
        session_log::rekey(src, &mut dst, old, new, id)?;
        // On disk before it replaces the only readable copy.
        dst.into_inner()
            .map_err(std::io::IntoInnerError::into_error)?
            .sync_all()?;
        std::fs::rename(&tmp, &path)?;
        Ok(())
    })();
    if let Err(e) = result {
        tracing::warn!(error = %e, "could not re-encrypt a session log");
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

/// Auto-unlock on this device: opens the vault at startup without any prompt (opt-in). On
/// needs `proof` that the user can open the vault; off deletes the key-store entry.
#[tauri::command]
#[specta::specta]
pub async fn vault_set_auto_unlock(
    state: State<'_, AppState>,
    enabled: bool,
    proof: Option<UnlockRequest>,
) -> CmdResult<VaultStatus> {
    let (slots, vault_id) = unlocked_slots(&state)?;
    let existing = ids_of(&slots, SlotKind::AutoUnlock);
    if enabled {
        if existing.is_empty() {
            prove(&state, proof).await?;
            let prepared = tauri::async_runtime::spawn_blocking(move || {
                unlock::prepare_auto_unlock(platform::key_store().as_ref(), vault_id)
            })
            .await
            .map_err(join_err)??;
            add(&state, prepared, Vec::new()).await?;
        }
    } else {
        remove(&state, existing).await?;
    }
    status(&state).await
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    #[cfg(unix)]
    #[test]
    fn the_vaults_dir_is_private() {
        use std::os::unix::fs::PermissionsExt as _;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("data").join("vaults");
        super::create_vaults_dir(&dir).unwrap();
        let mode = || std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(), 0o700);
        // An existing directory is tightened too.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        super::create_vaults_dir(&dir).unwrap();
        assert_eq!(mode(), 0o700);
    }

    #[test]
    fn requests_do_not_print_secrets() {
        use super::{CreateVaultRequest, Method, UnlockRequest};
        let secret = uuid::Uuid::new_v4().to_string();
        let requests = [
            UnlockRequest::Password {
                password: secret.clone(),
            },
            UnlockRequest::TwoFactor {
                password: secret.clone(),
                pin: Some(secret.clone()),
            },
            UnlockRequest::Pin {
                pin: secret.clone(),
            },
            UnlockRequest::RecoveryCode {
                code: secret.clone(),
            },
        ];
        for r in requests {
            let printed = format!("{:?}", Method::Ui(r));
            assert!(!printed.contains(&secret), "{printed}");
        }
        let create = CreateVaultRequest {
            name: "work".into(),
            password: Some(secret.clone()),
            device_unlock: false,
        };
        let printed = format!("{create:?}");
        assert!(
            printed.contains("work") && !printed.contains(&secret),
            "{printed}"
        );
    }

    #[test]
    fn recovery_code_files_are_private() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("codes.txt");
        super::write_private(&path, b"first, longer content").unwrap();
        super::write_private(&path, b"second").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
