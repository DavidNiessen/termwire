// SPDX-License-Identifier: GPL-3.0-or-later
//! Telling text from binary files and decoding/encoding text for an editor, so that a file is
//! saved back in the encoding it was read in (UTF-8 with or without BOM, UTF-16 LE/BE with BOM,
//! or Windows-1252 for legacy 8-bit files).

use crate::error::FsError;

/// Encoding of a text file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    /// Windows-1252 (a superset of ISO-8859-1's printable characters).
    Windows1252,
}

impl TextEncoding {
    /// Stable identifier (`utf8`, `utf8bom`, `utf16le`, `utf16be`, `windows1252`).
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Utf8 => "utf8",
            Self::Utf8Bom => "utf8bom",
            Self::Utf16Le => "utf16le",
            Self::Utf16Be => "utf16be",
            Self::Windows1252 => "windows1252",
        }
    }

    /// The encoding for an identifier of [`Self::id`].
    #[must_use]
    pub fn from_id(id: &str) -> Option<Self> {
        [
            Self::Utf8,
            Self::Utf8Bom,
            Self::Utf16Le,
            Self::Utf16Be,
            Self::Windows1252,
        ]
        .into_iter()
        .find(|e| e.id() == id)
    }
}

/// How many leading bytes are inspected to decide whether a file is binary.
const SNIFF: usize = 8192;

/// Characters 0x80–0x9F of Windows-1252 (`\0` where the code page has no character).
const CP1252_HIGH: [char; 32] = [
    '€', '\0', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\0', 'Ž', '\0', '\0', '‘',
    '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\0', 'ž', 'Ÿ',
];

/// Whether `bytes` look like a binary file rather than text (NUL bytes or many control
/// characters near the start; UTF-16 with a BOM counts as text).
#[must_use]
pub fn looks_binary(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return false;
    }
    let head = &bytes[..bytes.len().min(SNIFF)];
    if head.contains(&0) {
        return true;
    }
    let control = head
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t' | 0x0C | 0x1B | 0x08))
        .count();
    control * 10 > head.len().max(1)
}

fn decode_utf16(bytes: &[u8], little: bool) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| {
            if little {
                u16::from_le_bytes([c[0], c[1]])
            } else {
                u16::from_be_bytes([c[0], c[1]])
            }
        })
        .collect();
    String::from_utf16(&units).ok()
}

fn decode_cp1252(bytes: &[u8]) -> Option<String> {
    bytes
        .iter()
        .map(|&b| match b {
            0x80..=0x9F => Some(CP1252_HIGH[usize::from(b - 0x80)]).filter(|&c| c != '\0'),
            _ => Some(char::from(b)),
        })
        .collect()
}

/// Decodes `bytes` as text; `None` for binary content.
#[must_use]
pub fn decode(bytes: &[u8]) -> Option<(String, TextEncoding)> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return std::str::from_utf8(rest)
            .ok()
            .map(|s| (s.to_owned(), TextEncoding::Utf8Bom));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return decode_utf16(rest, true).map(|s| (s, TextEncoding::Utf16Le));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return decode_utf16(rest, false).map(|s| (s, TextEncoding::Utf16Be));
    }
    if looks_binary(bytes) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => Some((s.to_owned(), TextEncoding::Utf8)),
        Err(_) => decode_cp1252(bytes).map(|s| (s, TextEncoding::Windows1252)),
    }
}

/// Encodes `text` in `encoding` (with its BOM where it has one).
///
/// # Errors
/// [`FsError::Unsupported`] when `text` has characters Windows-1252 cannot represent.
pub fn encode(text: &str, encoding: TextEncoding) -> Result<Vec<u8>, FsError> {
    Ok(match encoding {
        TextEncoding::Utf8 => text.as_bytes().to_vec(),
        TextEncoding::Utf8Bom => {
            let mut v = vec![0xEF, 0xBB, 0xBF];
            v.extend_from_slice(text.as_bytes());
            v
        }
        TextEncoding::Utf16Le | TextEncoding::Utf16Be => {
            let little = encoding == TextEncoding::Utf16Le;
            let mut v = if little {
                vec![0xFF, 0xFE]
            } else {
                vec![0xFE, 0xFF]
            };
            for u in text.encode_utf16() {
                v.extend_from_slice(&if little {
                    u.to_le_bytes()
                } else {
                    u.to_be_bytes()
                });
            }
            v
        }
        TextEncoding::Windows1252 => text
            .chars()
            .map(|c| match u32::from(c) {
                n @ (0..=0x7F | 0xA0..=0xFF) => u8::try_from(n).ok(),
                _ => CP1252_HIGH
                    .iter()
                    .position(|&h| h == c && h != '\0')
                    .and_then(|i| u8::try_from(0x80 + i).ok()),
            })
            .collect::<Option<Vec<u8>>>()
            .ok_or_else(|| {
                FsError::Unsupported("the text has characters Windows-1252 cannot store".into())
            })?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_every_encoding() {
        let text = "héllo wörld € ✓\r\nline 2\n";
        for enc in [
            TextEncoding::Utf8,
            TextEncoding::Utf8Bom,
            TextEncoding::Utf16Le,
            TextEncoding::Utf16Be,
        ] {
            let bytes = encode(text, enc).expect("encode");
            assert_eq!(decode(&bytes), Some((text.to_owned(), enc)), "{enc:?}");
            assert_eq!(TextEncoding::from_id(enc.id()), Some(enc));
        }
        let legacy = "café € naïve";
        let bytes = encode(legacy, TextEncoding::Windows1252).expect("encode");
        assert_eq!(bytes[3], 0xE9);
        assert_eq!(bytes[5], 0x80);
        assert_eq!(
            decode(&bytes),
            Some((legacy.to_owned(), TextEncoding::Windows1252))
        );
        assert!(encode("✓", TextEncoding::Windows1252).is_err());
    }

    #[test]
    fn tells_binary_from_text() {
        assert!(looks_binary(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"));
        assert!(looks_binary(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
        assert!(!looks_binary(b"plain text\twith tabs\n"));
        assert!(!looks_binary(b"\x1b[31mcoloured log\x1b[0m\n"));
        assert!(!looks_binary(&[]));
        assert_eq!(decode(b"\0\x01binary"), None);
        assert_eq!(decode(b""), Some((String::new(), TextEncoding::Utf8)));
        // Odd-length UTF-16 is not text.
        assert_eq!(decode(&[0xFF, 0xFE, 0x41]), None);
    }
}
