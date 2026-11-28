// SPDX-License-Identifier: GPL-3.0-or-later
//! Wire format of the pairing channel: framing, the SPAKE2 handshake, the key schedule, the
//! AEAD frames and the messages inside them (see the module docs of [`super`]).
//!
//! Everything here parses untrusted input: every length is checked before anything is
//! allocated, and every message is validated before it is used.

use super::{PairingContent, PairingPayload, ReceivedVault};
use crate::error::SyncError;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use spake2::{Ed25519Group, Identity, Password, Spake2};
use std::collections::HashSet;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;
use vault::{SealedOp, SymmetricKey};
use zeroize::{Zeroize, Zeroizing};

/// First bytes of the joiner's hello.
pub(crate) const MAGIC: &[u8; 6] = b"VPPAIR";
/// Version of the wire protocol (matches the payload version).
pub(crate) const WIRE_VERSION: u8 = 2;
/// A SPAKE2 message over Ed25519: one side byte and a compressed point.
pub(crate) const SPAKE_MSG_LEN: usize = 33;
pub(crate) const CONFIRM_LEN: usize = 32;
pub(crate) const NONCE_LEN: usize = 16;
pub(crate) const HELLO_LEN: usize = MAGIC.len() + 1 + NONCE_LEN + SPAKE_MSG_LEN;
const REPLY_OK_LEN: usize = 1 + SPAKE_MSG_LEN + CONFIRM_LEN;
/// Largest handshake frame accepted (they are all fixed-size and much smaller).
pub(crate) const MAX_HANDSHAKE_FRAME: usize = 128;
/// Target plaintext size of one batch of ops.
pub(crate) const CHUNK_BYTES: usize = 512 * 1024;
/// Largest encrypted frame accepted (a batch, or a manifest, plus type byte and tag).
pub(crate) const MAX_FRAME: usize = 1024 * 1024;
/// Largest manifest accepted (vault key, backend configuration and secret).
const MAX_MANIFEST: usize = 256 * 1024;
/// Largest transfer accepted (sum of all op batches), the same limit as for sync segments.
pub const MAX_TRANSFER_BYTES: u64 = crate::engine::MAX_SEGMENT_BYTES;
/// Largest number of ops accepted.
pub const MAX_TRANSFER_OPS: u64 = 10_000_000;

pub(crate) const STATUS_OK: u8 = 0;
pub(crate) const STATUS_UNKNOWN_OFFER: u8 = 1;

pub(crate) const MSG_MANIFEST: u8 = 1;
pub(crate) const MSG_OPS: u8 = 2;
pub(crate) const MSG_DONE: u8 = 3;
pub(crate) const MSG_ACK: u8 = 4;
pub(crate) const MSG_ABORT: u8 = 5;

/// Reasons in an abort message.
pub(crate) const ABORT_UNAVAILABLE: u8 = 1;
pub(crate) const ABORT_INTERNAL: u8 = 2;

const ID_JOINER: &[u8] = b"vaultport/pairing/v2/joiner";
const ID_OFFERER: &[u8] = b"vaultport/pairing/v2/offerer";
const FRAME_AAD: &[u8] = b"vaultport/pairing/v2/frame";

fn bad(what: &str) -> SyncError {
    SyncError::Format(format!("pairing: {what}"))
}

// ----- framing ----------------------------------------------------------------------------

/// Writes one `u32 length ‖ body` frame.
pub(crate) async fn write_frame<W: AsyncWrite + Unpin>(
    w: &mut W,
    body: &[u8],
) -> Result<(), SyncError> {
    let len = u32::try_from(body.len()).map_err(|_| bad("frame too large"))?;
    w.write_all(&len.to_be_bytes()).await?;
    w.write_all(body).await?;
    w.flush().await?;
    Ok(())
}

/// Reads one frame of at most `max` bytes; the length is checked before allocating.
pub(crate) async fn read_frame<R: AsyncRead + Unpin>(
    r: &mut R,
    max: usize,
) -> Result<Vec<u8>, SyncError> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).await?;
    let len = u32::from_be_bytes(len) as usize;
    if len > max {
        return Err(bad("frame too large"));
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).await?;
    Ok(body)
}

// ----- handshake --------------------------------------------------------------------------

/// The joiner's first message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Hello {
    pub nonce: [u8; NONCE_LEN],
    pub spake: [u8; SPAKE_MSG_LEN],
}

impl Hello {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(HELLO_LEN);
        out.extend_from_slice(MAGIC);
        out.push(WIRE_VERSION);
        out.extend_from_slice(&self.nonce);
        out.extend_from_slice(&self.spake);
        out
    }

    pub fn decode(body: &[u8]) -> Result<Self, SyncError> {
        let rest = body
            .strip_prefix(MAGIC.as_slice())
            .ok_or_else(|| bad("not a pairing connection"))?;
        let (&version, rest) = rest.split_first().ok_or_else(|| bad("short hello"))?;
        if version != WIRE_VERSION {
            return Err(bad("unsupported version"));
        }
        if rest.len() != NONCE_LEN + SPAKE_MSG_LEN {
            return Err(bad("bad hello length"));
        }
        let (nonce, spake) = rest.split_at(NONCE_LEN);
        Ok(Self {
            nonce: nonce.try_into().map_err(|_| bad("bad nonce"))?,
            spake: spake.try_into().map_err(|_| bad("bad key share"))?,
        })
    }
}

/// The offerer's answer to a hello.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Reply {
    /// The offer is unknown or has expired.
    UnknownOffer,
    Ok {
        spake: [u8; SPAKE_MSG_LEN],
        confirm: [u8; CONFIRM_LEN],
    },
}

impl Reply {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::UnknownOffer => vec![STATUS_UNKNOWN_OFFER],
            Self::Ok { spake, confirm } => {
                let mut out = Vec::with_capacity(REPLY_OK_LEN);
                out.push(STATUS_OK);
                out.extend_from_slice(spake);
                out.extend_from_slice(confirm);
                out
            }
        }
    }

    pub fn decode(body: &[u8]) -> Result<Self, SyncError> {
        match body.split_first() {
            Some((&STATUS_UNKNOWN_OFFER, [])) => Ok(Self::UnknownOffer),
            Some((&STATUS_OK, rest)) if rest.len() == SPAKE_MSG_LEN + CONFIRM_LEN => {
                let (spake, confirm) = rest.split_at(SPAKE_MSG_LEN);
                Ok(Self::Ok {
                    spake: spake.try_into().map_err(|_| bad("bad key share"))?,
                    confirm: confirm.try_into().map_err(|_| bad("bad confirmation"))?,
                })
            }
            _ => Err(bad("bad reply")),
        }
    }
}

/// The SPAKE2 password: the normalized code, bound to the offer.
fn spake_password(code: &str, binding: &[u8; 32]) -> Password {
    let hk = Hkdf::<Sha256>::new(Some(binding), code.as_bytes());
    let mut pw = Zeroizing::new([0u8; 32]);
    hk.expand(b"vaultport/pairing/v2/password", pw.as_mut())
        .expect("32-byte HKDF output is always valid");
    Password::new(pw.as_slice())
}

/// Per-session keys derived from the SPAKE2 output and the transcript.
pub(crate) struct SessionKeys {
    pub confirm_offerer: Zeroizing<[u8; CONFIRM_LEN]>,
    pub confirm_joiner: Zeroizing<[u8; CONFIRM_LEN]>,
    pub offerer_to_joiner: Zeroizing<[u8; 32]>,
    pub joiner_to_offerer: Zeroizing<[u8; 32]>,
}

fn session_keys(
    shared: &[u8],
    binding: &[u8; 32],
    hello: &Hello,
    offerer_spake: &[u8; SPAKE_MSG_LEN],
) -> SessionKeys {
    let mut th = Sha256::new();
    th.update(b"vaultport/pairing/v2/transcript");
    th.update(binding);
    th.update(hello.encode());
    th.update(offerer_spake);
    let th = th.finalize();
    let hk = Hkdf::<Sha256>::new(Some(&th), shared);
    let expand = |info: &[u8]| {
        let mut out = Zeroizing::new([0u8; 32]);
        hk.expand(info, out.as_mut())
            .expect("32-byte HKDF output is always valid");
        out
    };
    SessionKeys {
        confirm_offerer: expand(b"vaultport/pairing/v2/confirm/offerer"),
        confirm_joiner: expand(b"vaultport/pairing/v2/confirm/joiner"),
        offerer_to_joiner: expand(b"vaultport/pairing/v2/key/offerer-to-joiner"),
        joiner_to_offerer: expand(b"vaultport/pairing/v2/key/joiner-to-offerer"),
    }
}

/// Constant-time comparison of a received confirmation.
pub(crate) fn confirm_matches(expected: &[u8; CONFIRM_LEN], received: &[u8]) -> bool {
    received.len() == CONFIRM_LEN && bool::from(expected.as_slice().ct_eq(received))
}

/// Joiner side of the handshake before the reply arrives.
pub(crate) struct JoinerStart {
    state: Spake2<Ed25519Group>,
    pub hello: Hello,
    binding: [u8; 32],
}

impl JoinerStart {
    pub fn new(payload: &PairingPayload, normalized_code: &str) -> Result<Self, SyncError> {
        let binding = payload.binding()?;
        let nonce = payload.nonce_bytes()?;
        let (state, msg) = Spake2::<Ed25519Group>::start_a(
            &spake_password(normalized_code, &binding),
            &Identity::new(ID_JOINER),
            &Identity::new(ID_OFFERER),
        );
        Ok(Self {
            state,
            hello: Hello {
                nonce,
                spake: msg.try_into().map_err(|_| bad("bad key share"))?,
            },
            binding,
        })
    }

    /// Processes an `Ok` reply: fails with [`SyncError::Authentication`] when the offerer
    /// used another code (or the reply was tampered with).
    pub fn finish(
        self,
        spake: &[u8; SPAKE_MSG_LEN],
        confirm: &[u8; CONFIRM_LEN],
    ) -> Result<SessionKeys, SyncError> {
        let shared = Zeroizing::new(self.state.finish(spake).map_err(|_| bad("bad key share"))?);
        let keys = session_keys(&shared, &self.binding, &self.hello, spake);
        if !confirm_matches(&keys.confirm_offerer, confirm) {
            return Err(SyncError::Authentication);
        }
        Ok(keys)
    }
}

/// Offerer side of the handshake: answers a hello.
pub(crate) fn offerer_respond(
    payload: &PairingPayload,
    normalized_code: &str,
    hello: &Hello,
) -> Result<(Reply, SessionKeys), SyncError> {
    let binding = payload.binding()?;
    let (state, msg) = Spake2::<Ed25519Group>::start_b(
        &spake_password(normalized_code, &binding),
        &Identity::new(ID_JOINER),
        &Identity::new(ID_OFFERER),
    );
    let spake: [u8; SPAKE_MSG_LEN] = msg.try_into().map_err(|_| bad("bad key share"))?;
    let shared = Zeroizing::new(
        state
            .finish(&hello.spake)
            .map_err(|_| bad("bad key share"))?,
    );
    let keys = session_keys(&shared, &binding, hello, &spake);
    let confirm = *keys.confirm_offerer;
    Ok((Reply::Ok { spake, confirm }, keys))
}

// ----- AEAD frames ------------------------------------------------------------------------

/// One direction of the channel: ChaCha20-Poly1305 with a 96-bit big-endian frame counter
/// as nonce. Each direction has its own key, so nonces never repeat under one key.
pub(crate) struct Direction {
    cipher: ChaCha20Poly1305,
    counter: u64,
}

impl std::fmt::Debug for Direction {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Direction")
            .field("counter", &self.counter)
            .finish_non_exhaustive()
    }
}

impl Direction {
    pub fn new(key: &[u8; 32]) -> Self {
        Self {
            cipher: ChaCha20Poly1305::new(Key::from_slice(key)),
            counter: 0,
        }
    }

    fn nonce(&mut self) -> Result<Nonce, SyncError> {
        let mut n = [0u8; 12];
        n[4..].copy_from_slice(&self.counter.to_be_bytes());
        self.counter = self
            .counter
            .checked_add(1)
            .ok_or_else(|| bad("too many frames"))?;
        Ok(*Nonce::from_slice(&n))
    }

    pub fn seal(&mut self, plain: &[u8]) -> Result<Vec<u8>, SyncError> {
        let nonce = self.nonce()?;
        self.cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: plain,
                    aad: FRAME_AAD,
                },
            )
            .map_err(|_| bad("encryption failed"))
    }

    /// Opens the next frame; a modified, replayed, reordered or dropped frame fails
    /// authentication.
    pub fn open(&mut self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, SyncError> {
        let nonce = self.nonce()?;
        self.cipher
            .decrypt(
                &nonce,
                Payload {
                    msg: sealed,
                    aad: FRAME_AAD,
                },
            )
            .map(Zeroizing::new)
            .map_err(|_| SyncError::Authentication)
    }
}

/// Both directions as seen by one side.
#[derive(Debug)]
pub(crate) struct Channel {
    pub send: Direction,
    pub recv: Direction,
}

impl Channel {
    pub fn offerer(keys: &SessionKeys) -> Self {
        Self {
            send: Direction::new(&keys.offerer_to_joiner),
            recv: Direction::new(&keys.joiner_to_offerer),
        }
    }

    pub fn joiner(keys: &SessionKeys) -> Self {
        Self {
            send: Direction::new(&keys.joiner_to_offerer),
            recv: Direction::new(&keys.offerer_to_joiner),
        }
    }

    pub async fn send<W: AsyncWrite + Unpin>(
        &mut self,
        w: &mut W,
        kind: u8,
        body: &[u8],
    ) -> Result<(), SyncError> {
        let mut plain = Zeroizing::new(Vec::with_capacity(1 + body.len()));
        plain.push(kind);
        plain.extend_from_slice(body);
        let sealed = self.send.seal(&plain)?;
        write_frame(w, &sealed).await
    }

    pub async fn recv<R: AsyncRead + Unpin>(
        &mut self,
        r: &mut R,
    ) -> Result<Zeroizing<Vec<u8>>, SyncError> {
        let sealed = read_frame(r, MAX_FRAME).await?;
        self.recv.open(&sealed)
    }
}

// ----- messages ---------------------------------------------------------------------------

/// First message of the transfer (offerer → joiner).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    vault_id: Uuid,
    /// The vault key (32 bytes, base64url).
    vault_key: String,
    op_count: u64,
    /// Sum of the sizes of all op batches.
    total_bytes: u64,
    /// Non-secret sync target configuration, `null` without one.
    backend: serde_json::Value,
    /// The sync target's secret (base64url), if any.
    #[serde(default)]
    backend_secret: Option<String>,
}

impl Drop for Manifest {
    fn drop(&mut self) {
        self.vault_key.zeroize();
        if let Some(s) = self.backend_secret.as_mut() {
            s.zeroize();
        }
    }
}

/// The content of a transfer, split into frames.
pub(crate) struct Outgoing {
    pub manifest: Zeroizing<Vec<u8>>,
    pub batches: Vec<Vec<u8>>,
    pub op_count: usize,
    pub total_bytes: u64,
}

/// Splits the ops into JSON arrays of about [`CHUNK_BYTES`] each.
fn batches(ops: &[SealedOp]) -> Result<Vec<Vec<u8>>, SyncError> {
    let mut out = Vec::new();
    let mut cur: Vec<u8> = Vec::new();
    for op in ops {
        let json = serde_json::to_vec(op).map_err(|e| SyncError::Format(e.to_string()))?;
        if json.len() + 2 > MAX_FRAME - 64 {
            return Err(bad("operation too large"));
        }
        if !cur.is_empty() && cur.len() + json.len() + 2 > CHUNK_BYTES {
            cur.push(b']');
            out.push(std::mem::take(&mut cur));
        }
        cur.push(if cur.is_empty() { b'[' } else { b',' });
        cur.extend_from_slice(&json);
    }
    if !cur.is_empty() {
        cur.push(b']');
        out.push(cur);
    }
    Ok(out)
}

impl Outgoing {
    pub fn new(content: &PairingContent) -> Result<Self, SyncError> {
        let batches = batches(&content.ops)?;
        let total_bytes = batches.iter().map(|b| b.len() as u64).sum();
        let manifest = Manifest {
            vault_id: content.vault_id,
            vault_key: URL_SAFE_NO_PAD.encode(content.vault_key.as_bytes()),
            op_count: content.ops.len() as u64,
            total_bytes,
            backend: content.backend.clone(),
            backend_secret: content
                .backend_secret
                .as_ref()
                .map(|s| URL_SAFE_NO_PAD.encode(s.as_slice())),
        };
        let manifest = Zeroizing::new(
            serde_json::to_vec(&manifest).map_err(|e| SyncError::Format(e.to_string()))?,
        );
        if manifest.len() > MAX_MANIFEST {
            return Err(bad("sync settings too large"));
        }
        Ok(Self {
            manifest,
            batches,
            op_count: content.ops.len(),
            total_bytes,
        })
    }
}

/// Checks that a decrypted frame from the joiner is the final acknowledgement.
pub(crate) fn expect_ack(plain: &[u8]) -> Result<(), SyncError> {
    if plain == [MSG_ACK] {
        Ok(())
    } else {
        Err(bad("unexpected message"))
    }
}

/// What a receiver did with a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    /// More messages follow; `received`/`total` bytes of op batches so far.
    Continue { received: u64, total: u64 },
    /// The transfer is complete.
    Done,
}

/// What the manifest announced.
struct Announced {
    vault_key: SymmetricKey,
    op_count: u64,
    total: u64,
    backend: serde_json::Value,
    secret: Option<Zeroizing<Vec<u8>>>,
}

/// The joiner's state machine over decrypted messages. Validates sizes, counts, the vault
/// id and the structure of every message; never trusts the manifest's totals beyond the
/// global limits.
pub(crate) struct Receiver {
    expected_vault: Uuid,
    manifest: Option<Announced>,
    ops: Vec<SealedOp>,
    ids: HashSet<Uuid>,
    received: u64,
    done: bool,
}

impl std::fmt::Debug for Receiver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Receiver")
            .field("ops", &self.ops.len())
            .field("received", &self.received)
            .finish_non_exhaustive()
    }
}

impl Receiver {
    pub fn new(expected_vault: Uuid) -> Self {
        Self {
            expected_vault,
            manifest: None,
            ops: Vec::new(),
            ids: HashSet::new(),
            received: 0,
            done: false,
        }
    }

    pub fn push(&mut self, plain: &[u8]) -> Result<Step, SyncError> {
        if self.done {
            return Err(bad("data after the end"));
        }
        let (&kind, body) = plain.split_first().ok_or_else(|| bad("empty message"))?;
        match (kind, self.manifest.as_ref()) {
            (MSG_ABORT, _) => Err(SyncError::PeerAborted(match body {
                [ABORT_UNAVAILABLE] => "its vault is locked or no longer available".into(),
                _ => "it could not send its vault".into(),
            })),
            (MSG_MANIFEST, None) => {
                if body.len() > MAX_MANIFEST {
                    return Err(bad("manifest too large"));
                }
                let mut m: Manifest = serde_json::from_slice(body).map_err(|_| bad("manifest"))?;
                if m.vault_id != self.expected_vault {
                    return Err(bad("the other device sent a different vault"));
                }
                if m.op_count > MAX_TRANSFER_OPS || m.total_bytes > MAX_TRANSFER_BYTES {
                    return Err(bad("the vault is too large to pair"));
                }
                if !(m.backend.is_null() || m.backend.is_object()) {
                    return Err(bad("sync settings"));
                }
                let key = Zeroizing::new(
                    URL_SAFE_NO_PAD
                        .decode(&m.vault_key)
                        .map_err(|_| bad("vault key"))?,
                );
                let key = SymmetricKey::from_slice(&key).map_err(|_| bad("vault key"))?;
                let secret = match &m.backend_secret {
                    None => None,
                    Some(s) => Some(Zeroizing::new(
                        URL_SAFE_NO_PAD.decode(s).map_err(|_| bad("sync secret"))?,
                    )),
                };
                if secret.is_some() && m.backend.is_null() {
                    return Err(bad("sync secret without settings"));
                }
                let backend = std::mem::take(&mut m.backend);
                // Reserve for at most a reasonable number of ops up front.
                self.ops
                    .reserve(usize::try_from(m.op_count.min(100_000)).unwrap_or(0));
                self.manifest = Some(Announced {
                    vault_key: key,
                    op_count: m.op_count,
                    total: m.total_bytes,
                    backend,
                    secret,
                });
                Ok(Step::Continue {
                    received: 0,
                    total: m.total_bytes,
                })
            }
            (MSG_OPS, Some(a)) => {
                let (op_count, total) = (a.op_count, a.total);
                self.received = self
                    .received
                    .checked_add(body.len() as u64)
                    .filter(|r| *r <= total)
                    .ok_or_else(|| bad("more data than announced"))?;
                let batch: Vec<SealedOp> =
                    serde_json::from_slice(body).map_err(|_| bad("operations"))?;
                if batch.is_empty() {
                    return Err(bad("empty batch"));
                }
                if self.ops.len() as u64 + batch.len() as u64 > op_count {
                    return Err(bad("more operations than announced"));
                }
                for op in &batch {
                    if op.blob.is_empty() || !self.ids.insert(op.id) {
                        return Err(bad("invalid or duplicate operation"));
                    }
                }
                self.ops.extend(batch);
                Ok(Step::Continue {
                    received: self.received,
                    total,
                })
            }
            (MSG_DONE, Some(a)) => {
                if !body.is_empty()
                    || self.received != a.total
                    || self.ops.len() as u64 != a.op_count
                {
                    return Err(bad("incomplete transfer"));
                }
                self.done = true;
                Ok(Step::Done)
            }
            _ => Err(bad("unexpected message")),
        }
    }

    /// The received vault, once [`Step::Done`] was returned.
    pub fn finish(self) -> Result<ReceivedVault, SyncError> {
        let Some(a) = self.manifest.filter(|_| self.done) else {
            return Err(bad("incomplete transfer"));
        };
        Ok(ReceivedVault {
            vault_id: self.expected_vault,
            vault_key: a.vault_key,
            ops: self.ops,
            backend: a.backend,
            backend_secret: a.secret,
        })
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn op(n: u8, len: usize) -> SealedOp {
        SealedOp {
            id: Uuid::from_bytes([n; 16]),
            blob: vec![n; len],
        }
    }

    #[test]
    fn hello_and_reply_roundtrip_and_reject_garbage() {
        let h = Hello {
            nonce: [7; NONCE_LEN],
            spake: [9; SPAKE_MSG_LEN],
        };
        assert_eq!(Hello::decode(&h.encode()).unwrap(), h);
        assert_eq!(h.encode().len(), HELLO_LEN);
        assert!(Hello::decode(b"GET / HTTP/1.1\r\n").is_err());
        let mut v = h.encode();
        v[6] = 1;
        assert!(Hello::decode(&v).is_err());
        assert!(Hello::decode(&h.encode()[..HELLO_LEN - 1]).is_err());

        let r = Reply::Ok {
            spake: [1; SPAKE_MSG_LEN],
            confirm: [2; CONFIRM_LEN],
        };
        assert_eq!(Reply::decode(&r.encode()).unwrap(), r);
        assert_eq!(
            Reply::decode(&Reply::UnknownOffer.encode()).unwrap(),
            Reply::UnknownOffer
        );
        assert!(Reply::decode(&[]).is_err());
        assert!(Reply::decode(&[0, 1, 2]).is_err());
        assert!(Reply::decode(&[1, 0]).is_err());
    }

    #[test]
    fn batches_split_and_parse_back() {
        let ops: Vec<SealedOp> = (0..40).map(|n| op(n, 40_000)).collect();
        let b = batches(&ops).unwrap();
        assert!(b.len() > 1);
        let back: Vec<SealedOp> = b
            .iter()
            .flat_map(|b| serde_json::from_slice::<Vec<SealedOp>>(b).unwrap())
            .collect();
        assert_eq!(back, ops);
        assert!(b.iter().all(|b| b.len() <= CHUNK_BYTES));
        assert!(batches(&[]).unwrap().is_empty());
    }

    #[test]
    fn frames_count_and_reject_tampering() {
        let key = [3u8; 32];
        let mut a = Direction::new(&key);
        let mut b = Direction::new(&key);
        let f1 = a.seal(b"one").unwrap();
        let f2 = a.seal(b"two").unwrap();
        // Reordering (frame 2 first) fails, as does a flipped bit.
        let mut b2 = Direction::new(&key);
        assert!(matches!(b2.open(&f2), Err(SyncError::Authentication)));
        let mut t = f1.clone();
        t[0] ^= 1;
        let mut b3 = Direction::new(&key);
        assert!(matches!(b3.open(&t), Err(SyncError::Authentication)));
        assert_eq!(&**b.open(&f1).unwrap(), b"one");
        assert_eq!(&**b.open(&f2).unwrap(), b"two");
        // Replaying frame 2 fails.
        assert!(b.open(&f2).is_err());
    }

    fn manifest(vault: Uuid, ops: u64, total: u64) -> Vec<u8> {
        let mut v = vec![MSG_MANIFEST];
        v.extend(
            serde_json::to_vec(&serde_json::json!({
                "vaultId": vault,
                "vaultKey": URL_SAFE_NO_PAD.encode([5u8; 32]),
                "opCount": ops,
                "totalBytes": total,
                "backend": null,
            }))
            .unwrap(),
        );
        v
    }

    #[test]
    fn receiver_validates_everything() {
        let vault = Uuid::from_bytes([1; 16]);
        let batch = {
            let mut v = vec![MSG_OPS];
            v.extend(serde_json::to_vec(&vec![op(1, 10), op(2, 10)]).unwrap());
            v
        };
        let blen = batch.len() as u64 - 1;

        // Happy path.
        let mut r = Receiver::new(vault);
        assert!(matches!(
            r.push(&manifest(vault, 2, blen)).unwrap(),
            Step::Continue { total, .. } if total == blen
        ));
        assert!(matches!(
            r.push(&batch).unwrap(),
            Step::Continue { received, .. } if received == blen
        ));
        assert_eq!(r.push(&[MSG_DONE]).unwrap(), Step::Done);
        assert!(r.push(&[MSG_DONE]).is_err());
        let got = r.finish().unwrap();
        assert_eq!(got.ops.len(), 2);

        // Ops before the manifest, another vault, oversized announcements.
        assert!(Receiver::new(vault).push(&batch).is_err());
        assert!(
            Receiver::new(vault)
                .push(&manifest(Uuid::nil(), 2, blen))
                .is_err()
        );
        assert!(
            Receiver::new(vault)
                .push(&manifest(vault, 2, MAX_TRANSFER_BYTES + 1))
                .is_err()
        );
        assert!(
            Receiver::new(vault)
                .push(&manifest(vault, MAX_TRANSFER_OPS + 1, 1))
                .is_err()
        );
        // More bytes or ops than announced, duplicates, a premature end.
        let mut r = Receiver::new(vault);
        r.push(&manifest(vault, 2, blen - 1)).unwrap();
        assert!(r.push(&batch).is_err());
        let mut r = Receiver::new(vault);
        r.push(&manifest(vault, 1, blen)).unwrap();
        assert!(r.push(&batch).is_err());
        let mut dup = vec![MSG_OPS];
        dup.extend(serde_json::to_vec(&vec![op(1, 10), op(1, 10)]).unwrap());
        let mut r = Receiver::new(vault);
        r.push(&manifest(vault, 2, dup.len() as u64 - 1)).unwrap();
        assert!(r.push(&dup).is_err());
        let mut r = Receiver::new(vault);
        r.push(&manifest(vault, 2, blen)).unwrap();
        assert!(r.push(&[MSG_DONE]).is_err());
        assert!(Receiver::new(vault).finish().is_err());
        // Aborts and unknown messages.
        assert!(matches!(
            Receiver::new(vault).push(&[MSG_ABORT, ABORT_UNAVAILABLE]),
            Err(SyncError::PeerAborted(_))
        ));
        assert!(Receiver::new(vault).push(&[42]).is_err());
        assert!(Receiver::new(vault).push(&[]).is_err());
    }
}
