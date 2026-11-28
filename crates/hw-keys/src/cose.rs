// SPDX-License-Identifier: GPL-3.0-or-later
//! Parsing of `makeCredential` authenticator data (W3C WebAuthn §6.1) and the COSE public
//! key it carries (RFC 9053), for the WebAuthn backend, which hands us the raw bytes.
//!
//! Only what security keys produce for SSH is accepted: EC2 / P-256 / ES256 and
//! OKP / Ed25519 / EdDSA keys, encoded as definite-length CBOR. The parser is strict and
//! never panics on untrusted input.

// Only the Windows WebAuthn backend needs it; the tests and fuzz targets run everywhere.
#![cfg_attr(not(all(windows, feature = "fido2-hid")), allow(dead_code))]

use sha2::{Digest as _, Sha256};

use crate::error::{Error, Result};
use crate::sk::{SkAlgorithm, auth_data_flags};

const WHAT: &str = "makeCredential authenticator data";
const COSE: &str = "COSE public key";

/// Nesting limit for skipped CBOR values (COSE keys are flat maps).
const MAX_DEPTH: usize = 4;
/// Entry limit for the COSE key map.
const MAX_MAP_ENTRIES: u64 = 16;

/// The credential created by `makeCredential`, from its authenticator data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AttestedCredential {
    pub(crate) flags: u8,
    pub(crate) counter: u32,
    pub(crate) aaguid: [u8; 16],
    pub(crate) credential_id: Vec<u8>,
    pub(crate) algorithm: SkAlgorithm,
    /// Ed25519: 32 bytes; P-256: uncompressed SEC1 point (65 bytes).
    pub(crate) public_key: Vec<u8>,
}

/// Parses authenticator data with attested credential data:
/// `rpIdHash(32) || flags(1) || signCount(4) || aaguid(16) || credIdLen(2) || credId ||
/// COSE_Key [|| extensions]`, checking the rpIdHash against `application`.
pub(crate) fn parse_attested_auth_data(
    auth_data: &[u8],
    application: &str,
) -> Result<AttestedCredential> {
    if auth_data.len() < 55 {
        return Err(Error::malformed(WHAT, "too short"));
    }
    if auth_data[..32] != Sha256::digest(application.as_bytes())[..] {
        return Err(Error::malformed(
            WHAT,
            "rpIdHash does not match the application",
        ));
    }
    let flags = auth_data[32];
    if flags & auth_data_flags::ATTESTED_CREDENTIAL_DATA == 0 {
        return Err(Error::malformed(WHAT, "no attested credential data"));
    }
    let counter = u32::from_be_bytes([auth_data[33], auth_data[34], auth_data[35], auth_data[36]]);
    let mut aaguid = [0u8; 16];
    aaguid.copy_from_slice(&auth_data[37..53]);
    let id_len = usize::from(u16::from_be_bytes([auth_data[53], auth_data[54]]));
    let rest = &auth_data[55..];
    if id_len == 0 || id_len > rest.len() {
        return Err(Error::malformed(WHAT, "invalid credential id length"));
    }
    let (credential_id, rest) = rest.split_at(id_len);
    let (algorithm, public_key, used) = parse_cose_key(rest)?;
    let trailing = &rest[used..];
    // Extension data may follow the key only when the ED flag says so.
    if flags & auth_data_flags::EXTENSION_DATA == 0 && !trailing.is_empty() {
        return Err(Error::malformed(WHAT, "trailing data"));
    }
    Ok(AttestedCredential {
        flags,
        counter,
        aaguid,
        credential_id: credential_id.to_vec(),
        algorithm,
        public_key,
    })
}

/// Parses a COSE_Key, returning the algorithm, the public key bytes in [`crate::SkKey`]
/// form and the number of bytes consumed.
pub(crate) fn parse_cose_key(bytes: &[u8]) -> Result<(SkAlgorithm, Vec<u8>, usize)> {
    let mut cbor = Cbor::new(bytes);
    let entries = match cbor.head()? {
        (MAJOR_MAP, n) if n <= MAX_MAP_ENTRIES => n,
        _ => return Err(Error::malformed(COSE, "not a small CBOR map")),
    };
    let mut kty = None;
    let mut alg = None;
    let mut crv = None;
    let mut x: Option<&[u8]> = None;
    let mut y: Option<&[u8]> = None;
    let mut seen = Vec::with_capacity(entries as usize);
    for _ in 0..entries {
        let label = cbor.int()?;
        if seen.contains(&label) {
            return Err(Error::malformed(COSE, "duplicate label"));
        }
        seen.push(label);
        match label {
            1 => kty = Some(cbor.int()?),
            3 => alg = Some(cbor.int()?),
            -1 => crv = Some(cbor.int()?),
            -2 => x = Some(cbor.bytes()?),
            -3 => y = Some(cbor.bytes()?),
            _ => cbor.skip(0)?,
        }
    }
    let (algorithm, public_key) = match (kty, crv) {
        // OKP / Ed25519
        (Some(1), Some(6)) => {
            if alg.is_some_and(|a| a != -8) {
                return Err(Error::malformed(COSE, "unexpected algorithm for Ed25519"));
            }
            let x = x
                .filter(|x| x.len() == 32)
                .ok_or(Error::malformed(COSE, "Ed25519 key must be 32 bytes"))?;
            (SkAlgorithm::Ed25519, x.to_vec())
        }
        // EC2 / P-256
        (Some(2), Some(1)) => {
            if alg.is_some_and(|a| a != -7) {
                return Err(Error::malformed(COSE, "unexpected algorithm for P-256"));
            }
            let (Some(x), Some(y)) = (x, y) else {
                return Err(Error::malformed(COSE, "missing P-256 coordinates"));
            };
            if x.len() != 32 || y.len() != 32 {
                return Err(Error::malformed(COSE, "P-256 coordinates must be 32 bytes"));
            }
            let mut point = Vec::with_capacity(65);
            point.push(0x04);
            point.extend_from_slice(x);
            point.extend_from_slice(y);
            (SkAlgorithm::EcdsaP256, point)
        }
        _ => {
            return Err(Error::Unsupported(
                "the security key returned a key type other than Ed25519 or ECDSA P-256",
            ));
        }
    };
    Ok((algorithm, public_key, cbor.pos))
}

const MAJOR_UNSIGNED: u8 = 0;
const MAJOR_NEGATIVE: u8 = 1;
const MAJOR_BYTES: u8 = 2;
const MAJOR_TEXT: u8 = 3;
const MAJOR_ARRAY: u8 = 4;
const MAJOR_MAP: u8 = 5;
const MAJOR_TAG: u8 = 6;
const MAJOR_SIMPLE: u8 = 7;

/// A minimal definite-length CBOR reader.
struct Cbor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Cbor<'a> {
    const fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8]> {
        let end = self
            .pos
            .checked_add(len)
            .filter(|&end| end <= self.buf.len())
            .ok_or(Error::malformed(COSE, "truncated CBOR"))?;
        let out = &self.buf[self.pos..end];
        self.pos = end;
        Ok(out)
    }

    /// Reads an item head: major type and argument.
    fn head(&mut self) -> Result<(u8, u64)> {
        let first = self.take(1)?[0];
        let major = first >> 5;
        let info = first & 0x1f;
        let arg = match info {
            0..=23 => u64::from(info),
            24 => u64::from(self.take(1)?[0]),
            25 => {
                let b = self.take(2)?;
                u64::from(u16::from_be_bytes([b[0], b[1]]))
            }
            26 => {
                let b = self.take(4)?;
                u64::from(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
            }
            27 => {
                let b = self.take(8)?;
                u64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]])
            }
            _ => return Err(Error::malformed(COSE, "indefinite or reserved CBOR length")),
        };
        Ok((major, arg))
    }

    fn int(&mut self) -> Result<i64> {
        match self.head()? {
            (MAJOR_UNSIGNED, n) => {
                i64::try_from(n).map_err(|_| Error::malformed(COSE, "integer overflow"))
            }
            (MAJOR_NEGATIVE, n) => i64::try_from(n)
                .map(|n| -1 - n)
                .map_err(|_| Error::malformed(COSE, "integer overflow")),
            _ => Err(Error::malformed(COSE, "expected an integer")),
        }
    }

    fn bytes(&mut self) -> Result<&'a [u8]> {
        match self.head()? {
            (MAJOR_BYTES, n) => {
                let len =
                    usize::try_from(n).map_err(|_| Error::malformed(COSE, "length overflow"))?;
                self.take(len)
            }
            _ => Err(Error::malformed(COSE, "expected a byte string")),
        }
    }

    /// Skips one complete item.
    fn skip(&mut self, depth: usize) -> Result<()> {
        if depth > MAX_DEPTH {
            return Err(Error::malformed(COSE, "CBOR nested too deeply"));
        }
        let (major, arg) = self.head()?;
        match major {
            MAJOR_UNSIGNED | MAJOR_NEGATIVE | MAJOR_SIMPLE => Ok(()),
            MAJOR_BYTES | MAJOR_TEXT => {
                let len =
                    usize::try_from(arg).map_err(|_| Error::malformed(COSE, "length overflow"))?;
                self.take(len).map(drop)
            }
            MAJOR_ARRAY | MAJOR_MAP => {
                let items = if major == MAJOR_MAP {
                    arg.saturating_mul(2)
                } else {
                    arg
                };
                // Every item needs at least one byte, which bounds the loop by the input.
                if items > (self.buf.len() - self.pos) as u64 {
                    return Err(Error::malformed(COSE, "truncated CBOR"));
                }
                for _ in 0..items {
                    self.skip(depth + 1)?;
                }
                Ok(())
            }
            MAJOR_TAG => self.skip(depth + 1),
            _ => Err(Error::malformed(COSE, "invalid CBOR")),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// COSE EC2 key from the WebAuthn spec layout (`{1: 2, 3: -7, -1: 1, -2: x, -3: y}`).
    fn ec2_key(x: &[u8; 32], y: &[u8; 32]) -> Vec<u8> {
        let mut out = vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20];
        out.extend_from_slice(x);
        out.extend_from_slice(&[0x22, 0x58, 0x20]);
        out.extend_from_slice(y);
        out
    }

    /// COSE OKP key (`{1: 1, 3: -8, -1: 6, -2: x}`).
    fn okp_key(x: &[u8; 32]) -> Vec<u8> {
        let mut out = vec![0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21, 0x58, 0x20];
        out.extend_from_slice(x);
        out
    }

    fn auth_data(application: &str, flags: u8, credential_id: &[u8], cose: &[u8]) -> Vec<u8> {
        let mut out = Sha256::digest(application.as_bytes()).to_vec();
        out.push(flags);
        out.extend_from_slice(&7u32.to_be_bytes());
        out.extend_from_slice(&[0xaa; 16]);
        out.extend_from_slice(&(credential_id.len() as u16).to_be_bytes());
        out.extend_from_slice(credential_id);
        out.extend_from_slice(cose);
        out
    }

    #[test]
    fn parses_ec2_and_okp_keys() {
        let (alg, point, used) = parse_cose_key(&ec2_key(&[1; 32], &[2; 32])).unwrap();
        assert_eq!(alg, SkAlgorithm::EcdsaP256);
        assert_eq!(point[0], 0x04);
        assert_eq!(&point[1..33], &[1; 32]);
        assert_eq!(&point[33..], &[2; 32]);
        assert_eq!(used, 77);

        let (alg, key, used) = parse_cose_key(&okp_key(&[9; 32])).unwrap();
        assert_eq!(alg, SkAlgorithm::Ed25519);
        assert_eq!(key, vec![9; 32]);
        assert_eq!(used, 42);
    }

    #[test]
    fn parses_keys_in_any_order_and_skips_unknown_labels() {
        // {-2: x, -1: 6, 1: 1, 4: [1, "a", {2: h''}]}  (no alg, extra label)
        let mut cose = vec![0xa4, 0x21, 0x58, 0x20];
        cose.extend_from_slice(&[5; 32]);
        cose.extend_from_slice(&[
            0x20, 0x06, 0x01, 0x01, 0x04, 0x83, 0x01, 0x61, b'a', 0xa1, 0x02, 0x40,
        ]);
        let (alg, key, used) = parse_cose_key(&cose).unwrap();
        assert_eq!(
            (alg, key, used),
            (SkAlgorithm::Ed25519, vec![5; 32], cose.len())
        );
    }

    #[test]
    fn rejects_bad_cose_keys() {
        let good = ec2_key(&[1; 32], &[2; 32]);
        // Truncated anywhere.
        for len in 0..good.len() {
            assert!(parse_cose_key(&good[..len]).is_err(), "len {len}");
        }
        // RS256 / other key types.
        assert!(matches!(
            parse_cose_key(&[0xa2, 0x01, 0x03, 0x03, 0x39, 0x01, 0x00]),
            Err(Error::Unsupported(_))
        ));
        // Wrong algorithm for the curve.
        let mut wrong_alg = good.clone();
        wrong_alg[4] = 0x27; // -8
        assert!(parse_cose_key(&wrong_alg).is_err());
        // Short coordinate.
        let mut short = vec![0xa4, 0x01, 0x01, 0x20, 0x06, 0x21, 0x58, 0x1f];
        short.extend_from_slice(&[0; 31]);
        short.extend_from_slice(&[0x03, 0x27]);
        assert!(parse_cose_key(&short).is_err());
        // Duplicate label.
        assert!(parse_cose_key(&[0xa2, 0x01, 0x01, 0x01, 0x02]).is_err());
        // Indefinite-length map, non-map, huge map.
        assert!(parse_cose_key(&[0xbf, 0xff]).is_err());
        assert!(parse_cose_key(&[0x80]).is_err());
        assert!(parse_cose_key(&[0xb8, 0xff]).is_err());
        // Huge skipped array does not loop forever.
        assert!(
            parse_cose_key(&[
                0xa1, 0x04, 0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff
            ])
            .is_err()
        );
        // Deep nesting.
        let mut deep = vec![0xa1, 0x04];
        deep.extend_from_slice(&[0x81; 10]);
        deep.push(0x00);
        assert!(parse_cose_key(&deep).is_err());
    }

    #[test]
    fn parses_attested_auth_data() {
        let cose = okp_key(&[3; 32]);
        let data = auth_data("ssh:", 0x45, b"cred-id", &cose);
        let cred = parse_attested_auth_data(&data, "ssh:").unwrap();
        assert_eq!(cred.flags, 0x45);
        assert_eq!(cred.counter, 7);
        assert_eq!(cred.aaguid, [0xaa; 16]);
        assert_eq!(cred.credential_id, b"cred-id");
        assert_eq!(cred.algorithm, SkAlgorithm::Ed25519);
        assert_eq!(cred.public_key, vec![3; 32]);

        // Extensions are allowed after the key only with the ED flag.
        let mut with_ext = auth_data("ssh:", 0xc5, b"id", &cose);
        with_ext.extend_from_slice(&[0xa1, 0x6b]);
        with_ext.extend_from_slice(b"credProtect");
        with_ext.push(0x02);
        assert!(parse_attested_auth_data(&with_ext, "ssh:").is_ok());
        with_ext[32] = 0x45;
        assert!(parse_attested_auth_data(&with_ext, "ssh:").is_err());
    }

    #[test]
    fn rejects_bad_auth_data() {
        let cose = ec2_key(&[1; 32], &[2; 32]);
        let data = auth_data("ssh:", 0x41, b"id", &cose);
        assert!(parse_attested_auth_data(&data, "ssh:").is_ok());
        assert!(parse_attested_auth_data(&data, "ssh:other").is_err());
        let mut no_at = data.clone();
        no_at[32] = 0x01;
        assert!(parse_attested_auth_data(&no_at, "ssh:").is_err());
        for len in 0..data.len() {
            assert!(
                parse_attested_auth_data(&data[..len], "ssh:").is_err(),
                "len {len}"
            );
        }
        // Credential id length beyond the buffer, and zero.
        let mut long_id = data.clone();
        long_id[53] = 0xff;
        assert!(parse_attested_auth_data(&long_id, "ssh:").is_err());
        let empty_id = auth_data("ssh:", 0x41, b"", &cose);
        assert!(parse_attested_auth_data(&empty_id, "ssh:").is_err());
    }
}
