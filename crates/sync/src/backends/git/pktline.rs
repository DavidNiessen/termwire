// SPDX-License-Identifier: GPL-3.0-or-later
//! Git pkt-line framing (`gitprotocol-common`): a 4-digit hex length (including the four
//! length bytes) followed by the payload; `0000` is a flush packet.
//!
//! Only what the v0 smart protocol needs: no delimiter / response-end packets (protocol v2).

use crate::error::SyncError;
use tokio::io::{AsyncRead, AsyncReadExt};

/// Largest payload of one packet (65520 bytes including the header).
pub const MAX_DATA: usize = 65516;

/// One packet read from the remote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Packet {
    Flush,
    Data(Vec<u8>),
}

fn proto(msg: impl std::fmt::Display) -> SyncError {
    SyncError::Backend(format!("git protocol: {msg}"))
}

/// Encodes a data packet. Panics never; payloads longer than [`MAX_DATA`] are an error.
pub fn encode(out: &mut Vec<u8>, data: &[u8]) -> Result<(), SyncError> {
    if data.len() > MAX_DATA {
        return Err(proto("packet too long"));
    }
    out.extend_from_slice(format!("{:04x}", data.len() + 4).as_bytes());
    out.extend_from_slice(data);
    Ok(())
}

/// Encodes a text line (a trailing `\n` is added).
pub fn line(out: &mut Vec<u8>, text: &str) -> Result<(), SyncError> {
    let mut data = Vec::with_capacity(text.len() + 1);
    data.extend_from_slice(text.as_bytes());
    data.push(b'\n');
    encode(out, &data)
}

/// Appends a flush packet.
pub fn flush(out: &mut Vec<u8>) {
    out.extend_from_slice(b"0000");
}

/// Strips one trailing `\n` from a text packet.
#[must_use]
pub fn trim(data: &[u8]) -> &[u8] {
    data.strip_suffix(b"\n").unwrap_or(data)
}

fn parse_len(header: [u8; 4]) -> Result<usize, SyncError> {
    let text = std::str::from_utf8(&header).map_err(|_| proto("invalid packet header"))?;
    if !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(proto(format!("invalid packet header {text:?}")));
    }
    usize::from_str_radix(text, 16).map_err(|_| proto("invalid packet header"))
}

/// Reads one packet. Returns `None` at a clean end of stream (before any header byte).
/// `ERR <message>` packets become an error.
pub async fn read<R: AsyncRead + Unpin + ?Sized>(r: &mut R) -> Result<Option<Packet>, SyncError> {
    let mut header = [0u8; 4];
    let mut got = 0;
    while got < 4 {
        let n = r.read(&mut header[got..]).await?;
        if n == 0 {
            if got == 0 {
                return Ok(None);
            }
            return Err(proto("truncated packet header"));
        }
        got += n;
    }
    let len = parse_len(header)?;
    match len {
        0 => Ok(Some(Packet::Flush)),
        1..=3 => Err(proto(format!("unexpected special packet {len:04x}"))),
        _ if len > MAX_DATA + 4 => Err(proto("packet too long")),
        _ => {
            let mut data = vec![0u8; len - 4];
            r.read_exact(&mut data)
                .await
                .map_err(|_| proto("truncated packet"))?;
            if let Some(msg) = data.strip_prefix(b"ERR ") {
                return Err(SyncError::Backend(format!(
                    "git remote: {}",
                    String::from_utf8_lossy(trim(msg)).trim()
                )));
            }
            Ok(Some(Packet::Data(data)))
        }
    }
}

/// Reads packets from an in-memory buffer (e.g. the report nested in side-band data).
pub fn parse_all(mut buf: &[u8]) -> Result<Vec<Packet>, SyncError> {
    let mut out = Vec::new();
    while !buf.is_empty() {
        let header: [u8; 4] = buf
            .get(..4)
            .and_then(|h| h.try_into().ok())
            .ok_or_else(|| proto("truncated packet header"))?;
        let len = parse_len(header)?;
        if len == 0 {
            out.push(Packet::Flush);
            buf = &buf[4..];
            continue;
        }
        if len < 4 {
            return Err(proto("unexpected special packet"));
        }
        let data = buf.get(4..len).ok_or_else(|| proto("truncated packet"))?;
        out.push(Packet::Data(data.to_vec()));
        buf = &buf[len..];
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[tokio::test]
    async fn round_trip() {
        let mut out = Vec::new();
        line(&mut out, "want abc").unwrap();
        encode(&mut out, b"\x01bin").unwrap();
        flush(&mut out);
        assert_eq!(&out[..13], b"000dwant abc\n");
        let mut r: &[u8] = &out;
        assert_eq!(
            read(&mut r).await.unwrap(),
            Some(Packet::Data(b"want abc\n".to_vec()))
        );
        assert_eq!(
            read(&mut r).await.unwrap(),
            Some(Packet::Data(b"\x01bin".to_vec()))
        );
        assert_eq!(read(&mut r).await.unwrap(), Some(Packet::Flush));
        assert_eq!(read(&mut r).await.unwrap(), None);
        assert_eq!(
            parse_all(&out).unwrap(),
            vec![
                Packet::Data(b"want abc\n".to_vec()),
                Packet::Data(b"\x01bin".to_vec()),
                Packet::Flush
            ]
        );
    }

    #[tokio::test]
    async fn rejects_malformed_input() {
        for bad in [&b"00"[..], b"zzzz", b"0002", b"0009abc", b"fff1"] {
            let mut r: &[u8] = bad;
            assert!(read(&mut r).await.is_err(), "{bad:?}");
        }
        assert!(parse_all(b"0009abc").is_err());
        assert!(encode(&mut Vec::new(), &vec![0; MAX_DATA + 1]).is_err());
        let mut r: &[u8] = b"0016ERR access denied\n";
        let e = read(&mut r).await.unwrap_err().to_string();
        assert!(e.contains("access denied"), "{e}");
    }
}
