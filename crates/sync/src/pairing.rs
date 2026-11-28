// SPDX-License-Identifier: GPL-3.0-or-later
//! Pairing a new device with an existing vault, directly over the local network.
//!
//! No sync storage is involved: the device that has the vault (the **offerer**, device A)
//! sends the vault key and all of the vault's syncable operations to the new device (the
//! **joiner**, device B) over an encrypted, mutually authenticated TCP connection. B becomes
//! a proper replica of the same vault (same vault id, own device id) and can keep syncing
//! with A later through any sync target. If A has a sync target, its settings (and secret)
//! travel along so B keeps syncing right away.
//!
//! # Flow
//!
//! 1. A lists its LAN addresses ([`lan_addresses`]), binds a [`PairingListener`] on a random
//!    port and creates an offer ([`create_offer`]). It shows the [`PairingPayload`] as a QR
//!    code ([`PairingPayload::to_qr_string`]: vault id, random nonce, expiry, port and
//!    addresses; no secret) and, **separately**, the 8-character pairing code
//!    ([`PairingOffer::code`], e.g. `K7QM-2XPA`). It then runs [`serve`] until one transfer
//!    succeeds, the offer expires (10 minutes) or [`MAX_ATTEMPTS`] wrong codes were tried.
//! 2. B scans or pastes the payload, the user types the code, and B calls [`join`], which
//!    connects to every advertised address at once and uses the first that answers.
//! 3. Both run the SPAKE2 handshake keyed by the code, confirm the key, and A streams the
//!    vault. B validates everything and creates its replica with
//!    [`ReceivedVault::create_replica`].
//!
//! # Wire format (version 2)
//!
//! Every frame is `u32 big-endian length ‖ body`.
//!
//! ```text
//! B → A  hello    "VPPAIR" ‖ 0x02 ‖ nonce (16) ‖ SPAKE2 message (33)
//! A → B  reply    0x00 ‖ SPAKE2 message (33) ‖ confirm_A (32)     or 0x01: unknown offer
//! B → A  confirm  confirm_B (32)
//! A → B  sealed   MANIFEST  json { vaultId, vaultKey, opCount, totalBytes, backend, backendSecret }
//! A → B  sealed   OPS       json [SealedOp]        (≈512 KiB each, repeated)
//! A → B  sealed   DONE
//! B → A  sealed   ACK
//! ```
//!
//! A sealed frame is `ChaCha20-Poly1305(key_dir, nonce = 0⁴ ‖ counter_u64_be, aad, type ‖ body)`
//! with one key and one frame counter per direction; A may send `ABORT ‖ reason` instead.
//! The ops are the vault's own [`vault::SealedOp`]s, as in sync segments and `.vaultport`
//! exports (still encrypted with the vault key), and only syncable ones: operations of
//! device-local data (`put_secret(.., true)`, device-local settings such as this device's
//! sync targets and credentials) are never sent. The only device-local secret that
//! travels is the sync target secret the app passes explicitly.
//!
//! # Cryptography
//!
//! * `binding = SHA-256("vaultport/pairing/v2/offer" ‖ version ‖ vault id ‖ nonce ‖ expiry
//!   ‖ port ‖ addresses)` covers everything in the QR payload.
//! * `pw = HKDF-SHA256(salt = binding, ikm = normalized code, "vaultport/pairing/v2/password")`
//!   is the SPAKE2 password (Ed25519 group, RustCrypto `spake2`; B is side A, A is side B,
//!   with fixed role identities).
//! * From the SPAKE2 key `K` and `th = SHA-256(label ‖ binding ‖ hello ‖ A's message)`:
//!   `HKDF(salt = th, ikm = K)` yields `confirm_A`, `confirm_B` and the two direction keys.
//!   Confirmations are compared in constant time.
//!
//! # Threat model
//!
//! * **Passive network attacker** (sees all traffic, maybe the QR code too): learns nothing.
//!   The QR payload holds no key material, and SPAKE2 session keys cannot be computed from a
//!   transcript even by someone who later learns the code.
//! * **Active network attacker / impostor** (including one who photographed the QR code):
//!   each connection is one online guess of the 40-bit code: in SPAKE2 the attacker can
//!   only test the single password its own message was built with, so `confirm_A` does
//!   not allow an offline search. A counts a guess whenever it sent a reply and does not
//!   receive the matching `confirm_B`; after [`MAX_ATTEMPTS`] it stops listening. B stops at
//!   the first wrong confirmation. Success probability: at most a handful of guesses in
//!   2⁴⁰. A never sends anything derived from the vault before `confirm_B` checked out.
//! * **Modified QR payload** (other addresses, expiry, nonce): changes the binding, so the
//!   handshake fails; redirected connections reach only the attacker, which gets one guess.
//! * **Tampering, replay, reordering, truncation** of frames: AEAD with per-direction
//!   counters and an explicit end message; B accepts the data only after `DONE`.
//! * **Malicious or broken peer after authentication**: B validates sizes before allocating
//!   (frames ≤ 1 MiB, manifest ≤ 256 KiB, transfer ≤ [`MAX_TRANSFER_BYTES`], ops ≤
//!   [`MAX_TRANSFER_OPS`]), the vault id, counts, duplicates and JSON structure, and the
//!   vault itself authenticates every op with the vault key when the replica is built.
//! * **Shoulder surfing**: someone who sees both the QR code and the code, *and* reaches A
//!   on the network before B does, can pair. Pair in private; codes expire after
//!   [`PAIRING_TTL_MS`], and A stops after one successful transfer.
//! * **Denial of service**: anyone on the network can connect; A handles one connection
//!   at a time with a 15 s handshake timeout, and garbage does not count as a guess.

mod net;
mod wire;

use crate::error::SyncError;
use crate::keys::{now_ms, random, vault_key};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
pub use net::{MAX_ADDRS, PairingListener, lan_addresses, select_addresses};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::time::{Instant, timeout, timeout_at};
use uuid::Uuid;
use vault::{CreateOptions, SealedOp, SymmetricKey, Vault};
use wire::{Channel, Hello, JoinerStart, Outgoing, Receiver, Reply, Step};
pub use wire::{MAX_TRANSFER_BYTES, MAX_TRANSFER_OPS};
use zeroize::{Zeroize, Zeroizing};

/// Lifetime of a pairing offer.
pub const PAIRING_TTL_MS: i64 = 10 * 60 * 1000;
/// Prefix of the QR code string.
pub const QR_PREFIX: &str = "vaultport-pair:2:";
/// Prefix of offers from earlier versions (pairing through sync storage).
const LEGACY_QR_PREFIX: &str = "vaultport-pair:1:";
/// Payload version.
pub const PAIRING_VERSION: u32 = 2;
/// Wrong codes accepted before the offerer stops listening.
pub const MAX_ATTEMPTS: u32 = 3;
const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const MAX_QR: usize = 2048;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const FRAME_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// The QR code content. Contains no secret: it says where to find the offering device and
/// which offer to ask for; the pairing code is the only secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingPayload {
    pub version: u32,
    pub vault_id: Uuid,
    /// Random 16-byte offer id (hex), bound into the handshake.
    pub nonce: String,
    /// Unix ms after which the offer is refused.
    pub expires_at: i64,
    /// TCP port of the offering device.
    pub port: u16,
    /// Addresses of the offering device, in the order to prefer.
    pub addrs: Vec<IpAddr>,
}

impl PairingPayload {
    /// Encodes the payload for a QR code.
    pub fn to_qr_string(&self) -> Result<String, SyncError> {
        let json = serde_json::to_vec(self).map_err(|e| SyncError::Format(e.to_string()))?;
        Ok(format!("{QR_PREFIX}{}", URL_SAFE_NO_PAD.encode(json)))
    }

    /// Decodes and validates a scanned QR code / pasted pairing text.
    pub fn from_qr_string(s: &str) -> Result<Self, SyncError> {
        let bad = || SyncError::Format("not a pairing code".into());
        let s = s.trim();
        if s.starts_with(LEGACY_QR_PREFIX) {
            return Err(SyncError::Format(
                "this pairing code is from an older version of Vaultport; update both devices"
                    .into(),
            ));
        }
        let b64 = s.strip_prefix(QR_PREFIX).ok_or_else(bad)?;
        if b64.len() > MAX_QR {
            return Err(bad());
        }
        let json = URL_SAFE_NO_PAD.decode(b64).map_err(|_| bad())?;
        let payload: Self = serde_json::from_slice(&json).map_err(|_| bad())?;
        payload.validate()?;
        Ok(payload)
    }

    fn validate(&self) -> Result<(), SyncError> {
        let bad = |what: &str| SyncError::Format(format!("invalid pairing code: {what}"));
        if self.version != PAIRING_VERSION {
            return Err(SyncError::Format(format!(
                "unsupported pairing version {}",
                self.version
            )));
        }
        self.nonce_bytes().map_err(|_| bad("offer id"))?;
        if self.port == 0 {
            return Err(bad("port"));
        }
        if self.addrs.is_empty() || self.addrs.len() > MAX_ADDRS {
            return Err(bad("addresses"));
        }
        if !self.addrs.iter().all(|a| net::acceptable_candidate(*a)) {
            return Err(bad("addresses"));
        }
        Ok(())
    }

    fn nonce_bytes(&self) -> Result<[u8; wire::NONCE_LEN], SyncError> {
        let n = hex::decode(&self.nonce).map_err(|_| SyncError::Format("bad offer id".into()))?;
        n.try_into()
            .map_err(|_| SyncError::Format("bad offer id".into()))
    }

    /// Hash over every field, mixed into the handshake.
    fn binding(&self) -> Result<[u8; 32], SyncError> {
        let mut h = Sha256::new();
        h.update(b"vaultport/pairing/v2/offer");
        h.update(self.version.to_be_bytes());
        h.update(self.vault_id.as_bytes());
        h.update(self.nonce_bytes()?);
        h.update(self.expires_at.to_be_bytes());
        h.update(self.port.to_be_bytes());
        h.update([
            u8::try_from(self.addrs.len()).map_err(|_| SyncError::Format("addresses".into()))?
        ]);
        for a in &self.addrs {
            match a {
                IpAddr::V4(v4) => {
                    h.update([4]);
                    h.update(v4.octets());
                }
                IpAddr::V6(v6) => {
                    h.update([6]);
                    h.update(v6.octets());
                }
            }
        }
        Ok(h.finalize().into())
    }

    /// Candidate socket addresses, in order.
    pub fn candidates(&self) -> Vec<SocketAddr> {
        self.addrs
            .iter()
            .map(|a| SocketAddr::new(*a, self.port))
            .collect()
    }

    fn check_expiry(&self, now_ms: i64) -> Result<(), SyncError> {
        if now_ms > self.expires_at || self.expires_at - now_ms > PAIRING_TTL_MS + 60_000 {
            return Err(SyncError::Expired);
        }
        Ok(())
    }
}

/// An offer created on device A.
pub struct PairingOffer {
    pub payload: PairingPayload,
    code: Zeroizing<String>,
}

impl fmt::Debug for PairingOffer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairingOffer")
            .field("payload", &self.payload)
            .field("code", &"<redacted>")
            .finish()
    }
}

impl PairingOffer {
    /// The pairing code to display, formatted as `XXXX-XXXX`.
    #[must_use]
    pub fn code(&self) -> &str {
        &self.code
    }
}

fn generate_code() -> Result<Zeroizing<String>, SyncError> {
    let bytes = Zeroizing::new(random::<5>()?);
    let mut bits = 0u64;
    for b in bytes.iter() {
        bits = (bits << 8) | u64::from(*b);
    }
    let mut code = Zeroizing::new(String::with_capacity(9));
    for i in 0..8 {
        if i == 4 {
            code.push('-');
        }
        let idx = ((bits >> (35 - 5 * i)) & 0x1f) as usize;
        code.push(char::from(ALPHABET[idx]));
    }
    bits.zeroize();
    Ok(code)
}

/// Normalizes user input: case-insensitive, ignores spaces and dashes, maps 0/1/8 to O/I/B.
fn normalize_code(input: &str) -> Result<Zeroizing<String>, SyncError> {
    let mut out = Zeroizing::new(String::with_capacity(8));
    for c in input.chars() {
        let c = match c.to_ascii_uppercase() {
            ' ' | '-' => continue,
            '0' => 'O',
            '1' => 'I',
            '8' => 'B',
            c => c,
        };
        if !c.is_ascii() || !ALPHABET.contains(&(c as u8)) || out.len() == 8 {
            return Err(SyncError::Authentication);
        }
        out.push(c);
    }
    if out.len() != 8 {
        return Err(SyncError::Authentication);
    }
    Ok(out)
}

/// Creates an offer for the vault `vault_id`, reachable at `addrs`:`port` (device A).
pub fn create_offer(
    vault_id: Uuid,
    addrs: &[IpAddr],
    port: u16,
) -> Result<PairingOffer, SyncError> {
    create_offer_at(vault_id, addrs, port, now_ms())
}

/// [`create_offer`] with an explicit current time (tests).
pub fn create_offer_at(
    vault_id: Uuid,
    addrs: &[IpAddr],
    port: u16,
    now_ms: i64,
) -> Result<PairingOffer, SyncError> {
    let payload = PairingPayload {
        version: PAIRING_VERSION,
        vault_id,
        nonce: hex::encode(random::<{ wire::NONCE_LEN }>()?),
        expires_at: now_ms + PAIRING_TTL_MS,
        port,
        addrs: addrs.iter().copied().take(MAX_ADDRS).collect(),
    };
    payload.validate()?;
    Ok(PairingOffer {
        payload,
        code: generate_code()?,
    })
}

/// What device A sends: built from the unlocked vault once a joiner has authenticated.
pub struct PairingContent {
    vault_id: Uuid,
    vault_key: SymmetricKey,
    ops: Vec<SealedOp>,
    backend: serde_json::Value,
    backend_secret: Option<Zeroizing<Vec<u8>>>,
}

impl fmt::Debug for PairingContent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairingContent")
            .field("vault_id", &self.vault_id)
            .field("ops", &self.ops.len())
            .finish_non_exhaustive()
    }
}

impl PairingContent {
    /// The vault key and all syncable ops of `vault`, plus the sync target configuration
    /// (`null` for none) and its secret, which the app chooses to include.
    pub fn from_vault(
        vault: &Vault,
        backend: serde_json::Value,
        backend_secret: Option<&[u8]>,
    ) -> Result<Self, SyncError> {
        Ok(Self {
            vault_id: vault.vault_id(),
            vault_key: vault_key(vault)?,
            ops: vault.all_syncable_ops()?,
            backend,
            backend_secret: backend_secret.map(|s| Zeroizing::new(s.to_vec())),
        })
    }

    /// Number of ops that will be sent.
    pub fn op_count(&self) -> usize {
        self.ops.len()
    }
}

/// What device B received, fully validated and not yet stored.
pub struct ReceivedVault {
    vault_id: Uuid,
    vault_key: SymmetricKey,
    ops: Vec<SealedOp>,
    backend: serde_json::Value,
    backend_secret: Option<Zeroizing<Vec<u8>>>,
}

impl fmt::Debug for ReceivedVault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReceivedVault")
            .field("vault_id", &self.vault_id)
            .field("ops", &self.ops.len())
            .field("backend", &self.backend)
            .finish_non_exhaustive()
    }
}

impl ReceivedVault {
    pub fn vault_id(&self) -> Uuid {
        self.vault_id
    }

    pub fn op_count(&self) -> usize {
        self.ops.len()
    }

    /// The offering device's sync target configuration (`null` without one).
    pub fn backend(&self) -> &serde_json::Value {
        &self.backend
    }

    /// The sync target's secret, if the offering device included one.
    pub fn backend_secret(&self) -> Option<&[u8]> {
        self.backend_secret.as_deref().map(Vec::as_slice)
    }

    /// Creates the local replica at `dest` (which must not exist), protected by the local
    /// unlock methods in `local`, and applies the received ops. Every op is authenticated
    /// with the vault key; on any failure nothing is left behind.
    pub fn create_replica(
        &self,
        dest: &Path,
        local: &CreateOptions<'_>,
    ) -> Result<Vault, SyncError> {
        crate::export::replica_from_ops(dest, self.vault_id, &self.vault_key, &self.ops, local)
    }
}

/// Progress of a transfer in bytes of op data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

/// What happens while device A waits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ServeEvent {
    /// Someone tried a wrong code; `remaining` attempts are left.
    WrongCode { remaining: u32 },
    /// The other device proved it knows the code; the transfer starts.
    Authenticated,
    /// Transfer progress.
    Progress(Progress),
}

/// How [`serve`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ServeOutcome {
    /// One device paired; `ops` operations were sent.
    Paired { ops: usize },
    /// [`MAX_ATTEMPTS`] wrong codes were tried; the listener is closed.
    TooManyAttempts,
    /// The offer expired.
    Expired,
}

/// What happens while device B pairs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum JoinEvent {
    /// Connected to the other device at this address; the handshake starts.
    Connected(SocketAddr),
    /// The code was right; the transfer starts.
    Authenticated,
    /// Transfer progress.
    Progress(Progress),
}

/// Result of one connection on the offering side.
#[derive(Debug)]
enum ConnError {
    /// A reply was sent but no matching confirmation came back: one guess used up.
    WrongCode,
    /// Anything that does not count as a guess (garbage, timeouts before the reply,
    /// a broken connection during the transfer).
    Other(SyncError),
    /// The content could not be produced; pairing cannot continue.
    Fatal(SyncError),
}

async fn timed<T>(
    limit: Duration,
    f: impl Future<Output = Result<T, SyncError>>,
) -> Result<T, SyncError> {
    timeout(limit, f)
        .await
        .map_err(|_| SyncError::Backend("the other device stopped responding".into()))?
}

/// Runs the offering side over one connection (any byte stream). Returns the number of ops
/// sent. `content` is only called after the joiner proved it knows the code.
async fn serve_stream<S, C, E>(
    mut stream: S,
    offer: &PairingOffer,
    now_ms: i64,
    content: &mut C,
    on_event: &mut E,
) -> Result<usize, ConnError>
where
    S: AsyncRead + AsyncWrite + Unpin,
    C: FnMut() -> Result<PairingContent, SyncError>,
    E: FnMut(ServeEvent),
{
    let code = normalize_code(&offer.code).map_err(ConnError::Other)?;
    let hello = timed(
        HANDSHAKE_TIMEOUT,
        wire::read_frame(&mut stream, wire::MAX_HANDSHAKE_FRAME),
    )
    .await
    .and_then(|b| Hello::decode(&b))
    .map_err(ConnError::Other)?;
    let nonce = offer.payload.nonce_bytes().map_err(ConnError::Other)?;
    if hello.nonce != nonce || offer.payload.check_expiry(now_ms).is_err() {
        let _ = wire::write_frame(&mut stream, &Reply::UnknownOffer.encode()).await;
        return Err(ConnError::Other(SyncError::Expired));
    }
    // A malformed key share is rejected before anything key-dependent is sent.
    let (reply, keys) =
        wire::offerer_respond(&offer.payload, &code, &hello).map_err(ConnError::Other)?;
    drop(code);
    // From here on the peer can test one guess of the code.
    if wire::write_frame(&mut stream, &reply.encode())
        .await
        .is_err()
    {
        return Err(ConnError::WrongCode);
    }
    match timed(
        HANDSHAKE_TIMEOUT,
        wire::read_frame(&mut stream, wire::MAX_HANDSHAKE_FRAME),
    )
    .await
    {
        Ok(c) if wire::confirm_matches(&keys.confirm_joiner, &c) => {}
        _ => return Err(ConnError::WrongCode),
    }
    let mut channel = Channel::offerer(&keys);
    drop(keys);
    on_event(ServeEvent::Authenticated);

    let outgoing = match content().and_then(|c| Outgoing::new(&c)) {
        Ok(o) => o,
        Err(e) => {
            let reason = if matches!(e, SyncError::Vault(_)) {
                wire::ABORT_UNAVAILABLE
            } else {
                wire::ABORT_INTERNAL
            };
            let _ = channel.send(&mut stream, wire::MSG_ABORT, &[reason]).await;
            return Err(ConnError::Fatal(e));
        }
    };
    let total = outgoing.total_bytes;
    let send = async {
        timed(
            FRAME_TIMEOUT,
            channel.send(&mut stream, wire::MSG_MANIFEST, &outgoing.manifest),
        )
        .await?;
        on_event(ServeEvent::Progress(Progress { done: 0, total }));
        let mut done = 0u64;
        for batch in &outgoing.batches {
            timed(
                FRAME_TIMEOUT,
                channel.send(&mut stream, wire::MSG_OPS, batch),
            )
            .await?;
            done += batch.len() as u64;
            on_event(ServeEvent::Progress(Progress { done, total }));
        }
        timed(
            FRAME_TIMEOUT,
            channel.send(&mut stream, wire::MSG_DONE, &[]),
        )
        .await?;
        let ack = timed(FRAME_TIMEOUT, channel.recv(&mut stream)).await?;
        wire::expect_ack(&ack)
    };
    send.await.map_err(ConnError::Other)?;
    Ok(outgoing.op_count)
}

/// Runs the offering side until one device paired, the offer expired or too many wrong
/// codes were tried (device A). Connections are handled one at a time. `content` builds what
/// is sent (it is called only for an authenticated joiner, so the vault data is current);
/// if it fails, the joiner is told and the error is returned. Dropping the future (cancel)
/// closes the listener.
pub async fn serve<C, E>(
    listener: PairingListener,
    offer: &PairingOffer,
    mut content: C,
    mut on_event: E,
) -> Result<ServeOutcome, SyncError>
where
    C: FnMut() -> Result<PairingContent, SyncError>,
    E: FnMut(ServeEvent),
{
    let left = u64::try_from(offer.payload.expires_at - now_ms()).unwrap_or(0);
    let deadline = Instant::now() + Duration::from_millis(left);
    let mut failures = 0;
    loop {
        let Ok(accepted) = timeout_at(deadline, listener.accept()).await else {
            return Ok(ServeOutcome::Expired);
        };
        let stream = match accepted {
            Ok((s, _)) => s,
            Err(e) => {
                tracing::debug!("pairing: accept failed: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let _ = stream.set_nodelay(true);
        let conn = serve_stream(stream, offer, now_ms(), &mut content, &mut on_event);
        match timeout_at(deadline, conn).await {
            Err(_) => return Ok(ServeOutcome::Expired),
            Ok(Ok(ops)) => return Ok(ServeOutcome::Paired { ops }),
            Ok(Err(ConnError::WrongCode)) => {
                failures += 1;
                if failures >= MAX_ATTEMPTS {
                    return Ok(ServeOutcome::TooManyAttempts);
                }
                on_event(ServeEvent::WrongCode {
                    remaining: MAX_ATTEMPTS - failures,
                });
            }
            Ok(Err(ConnError::Other(e))) => tracing::debug!("pairing: connection failed: {e}"),
            Ok(Err(ConnError::Fatal(e))) => return Err(e),
        }
    }
}

/// Error of one joining attempt, and whether the handshake had succeeded.
struct JoinFailure {
    authenticated: bool,
    error: SyncError,
}

impl JoinFailure {
    /// Errors that trying another address will not fix.
    fn is_final(&self) -> bool {
        self.authenticated
            || matches!(
                self.error,
                SyncError::Authentication | SyncError::Expired | SyncError::PeerAborted(_)
            )
    }
}

async fn join_inner<S, E>(
    stream: &mut S,
    payload: &PairingPayload,
    code: &str,
    on_event: &mut E,
) -> Result<ReceivedVault, JoinFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
    E: FnMut(JoinEvent),
{
    let pre = |error| JoinFailure {
        authenticated: false,
        error,
    };
    let start = JoinerStart::new(payload, code).map_err(pre)?;
    wire::write_frame(stream, &start.hello.encode())
        .await
        .map_err(pre)?;
    let reply = timed(
        HANDSHAKE_TIMEOUT,
        wire::read_frame(stream, wire::MAX_HANDSHAKE_FRAME),
    )
    .await
    .and_then(|b| Reply::decode(&b))
    .map_err(pre)?;
    let keys = match reply {
        Reply::UnknownOffer => return Err(pre(SyncError::Expired)),
        Reply::Ok { spake, confirm } => start.finish(&spake, &confirm).map_err(pre)?,
    };
    wire::write_frame(stream, keys.confirm_joiner.as_slice())
        .await
        .map_err(pre)?;
    let mut channel = Channel::joiner(&keys);
    drop(keys);
    on_event(JoinEvent::Authenticated);

    let post = |error| JoinFailure {
        authenticated: true,
        error,
    };
    let mut receiver = Receiver::new(payload.vault_id);
    loop {
        let plain = timed(FRAME_TIMEOUT, channel.recv(stream))
            .await
            .map_err(post)?;
        match receiver.push(&plain).map_err(post)? {
            Step::Continue { received, total } => on_event(JoinEvent::Progress(Progress {
                done: received,
                total,
            })),
            Step::Done => break,
        }
    }
    let received = receiver.finish().map_err(post)?;
    channel
        .send(stream, wire::MSG_ACK, &[])
        .await
        .map_err(post)?;
    Ok(received)
}

/// Runs the joining side over one connection (any byte stream). Fails with
/// [`SyncError::Authentication`] for a wrong code, [`SyncError::Expired`] for an expired
/// or unknown offer.
pub async fn join_stream<S, E>(
    mut stream: S,
    payload: &PairingPayload,
    code: &str,
    now_ms: i64,
    mut on_event: E,
) -> Result<ReceivedVault, SyncError>
where
    S: AsyncRead + AsyncWrite + Unpin,
    E: FnMut(JoinEvent),
{
    payload.validate()?;
    payload.check_expiry(now_ms)?;
    let code = normalize_code(code)?;
    join_inner(&mut stream, payload, &code, &mut on_event)
        .await
        .map_err(|f| f.error)
}

/// Pairs with the offering device over the local network (device B): connects to all
/// advertised addresses at once and pairs over the first one that answers (trying the next
/// if a connection turns out not to be the offering device). Fails with
/// [`SyncError::Unreachable`] when no address works.
pub async fn join<E>(
    payload: &PairingPayload,
    code: &str,
    mut on_event: E,
) -> Result<ReceivedVault, SyncError>
where
    E: FnMut(JoinEvent),
{
    payload.validate()?;
    payload.check_expiry(now_ms())?;
    let code = normalize_code(code)?;
    let candidates = payload.candidates();
    let mut connects = tokio::task::JoinSet::new();
    for addr in candidates.iter().copied() {
        connects.spawn(async move {
            (
                addr,
                timeout(CONNECT_TIMEOUT, TcpStream::connect(addr)).await,
            )
        });
    }
    let mut last: Option<SyncError> = None;
    while let Some(next) = connects.join_next().await {
        let Ok((addr, Ok(Ok(mut stream)))) = next else {
            continue;
        };
        let _ = stream.set_nodelay(true);
        on_event(JoinEvent::Connected(addr));
        match join_inner(&mut stream, payload, &code, &mut on_event).await {
            Ok(v) => return Ok(v),
            Err(f) if f.is_final() => return Err(f.error),
            Err(f) => {
                tracing::debug!("pairing: {addr} did not work: {}", f.error);
                last = Some(f.error);
            }
        }
    }
    Err(SyncError::Unreachable(match last {
        Some(e) => format!(
            "no answer from {} ({e})",
            net::describe(&payload.addrs, payload.port)
        ),
        None => format!(
            "no answer from {}",
            net::describe(&payload.addrs, payload.port)
        ),
    }))
}

#[cfg(feature = "fuzzing")]
pub(crate) mod fuzzing {
    //! Entry points for `fuzz/fuzz_targets/pairing_protocol.rs`.
    use super::*;

    /// QR payload / pasted pairing text.
    pub fn pairing_payload(data: &[u8]) {
        let _ = PairingPayload::from_qr_string(&String::from_utf8_lossy(data));
    }

    /// Handshake messages as parsed by either side.
    pub fn pairing_handshake(data: &[u8]) {
        let _ = Hello::decode(data);
        let _ = Reply::decode(data);
    }

    /// A sequence of decrypted messages (`u16 length ‖ message`, repeated) fed to the
    /// joiner's state machine, as an authenticated but hostile offerer could send them.
    pub fn pairing_messages(data: &[u8]) {
        let mut r = Receiver::new(Uuid::from_bytes([1; 16]));
        let mut rest = data;
        while let Some((len, tail)) = rest.split_at_checked(2) {
            let len = usize::from(u16::from_be_bytes([len[0], len[1]]));
            let Some((msg, tail)) = tail.split_at_checked(len.min(tail.len())) else {
                break;
            };
            rest = tail;
            match r.push(msg) {
                Ok(Step::Continue { .. }) => {}
                Ok(Step::Done) => {
                    let _ = r.finish();
                    return;
                }
                Err(_) => return,
            }
        }
    }

    /// Raw bytes from a hostile peer, read by the joiner and by the offerer.
    pub fn pairing_streams(data: &[u8]) {
        let Ok(rt) = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
        else {
            return;
        };
        let payload = PairingPayload {
            version: PAIRING_VERSION,
            vault_id: Uuid::from_bytes([1; 16]),
            nonce: hex::encode([2u8; wire::NONCE_LEN]),
            expires_at: 1_000 + PAIRING_TTL_MS,
            port: 1,
            addrs: vec![IpAddr::from([127, 0, 0, 1])],
        };
        let offer = PairingOffer {
            payload: payload.clone(),
            code: Zeroizing::new("AAAA-AAAA".into()),
        };
        rt.block_on(async {
            let stream = Feed::new(data.to_vec());
            let _ = join_stream(stream, &payload, "AAAA-AAAA", 1_000, |_| {}).await;
            let stream = Feed::new(data.to_vec());
            let _ = serve_stream(
                stream,
                &offer,
                1_000,
                &mut || Err(SyncError::Format("fuzz".into())),
                &mut |_| {},
            )
            .await;
        });
    }

    /// A stream that yields fixed bytes and swallows writes.
    struct Feed {
        data: Vec<u8>,
        pos: usize,
    }

    impl Feed {
        fn new(data: Vec<u8>) -> Self {
            Self { data, pos: 0 }
        }
    }

    impl AsyncRead for Feed {
        fn poll_read(
            mut self: std::pin::Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            let n = buf.remaining().min(self.data.len() - self.pos);
            let pos = self.pos;
            buf.put_slice(&self.data[pos..pos + n]);
            self.pos += n;
            std::task::Poll::Ready(Ok(()))
        }
    }

    impl AsyncWrite for Feed {
        fn poll_write(
            self: std::pin::Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
            buf: &[u8],
        ) -> std::task::Poll<std::io::Result<usize>> {
            std::task::Poll::Ready(Ok(buf.len()))
        }
        fn poll_flush(
            self: std::pin::Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
        fn poll_shutdown(
            self: std::pin::Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
    }
}

#[cfg(test)]
mod tests;
