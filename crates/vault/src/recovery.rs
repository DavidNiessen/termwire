// SPDX-License-Identifier: GPL-3.0-or-later
//! Recovery codes: single-use codes that open the vault when the master password is forgotten
//! or the security keys are lost.
//!
//! Each code is its own [`SlotKind::RecoveryCode`] slot, with the code as the slot's factor.
//! A code carries 100 random bits (20 Crockford base32 characters, shown in groups of four),
//! far beyond guessing even against a copied vault file, so the factor goes straight into
//! HKDF without a password hash. Opening the vault with a code deletes its slot, so every code
//! works once. Recovery slots never count as the vault's last unlock method
//! ([`SlotKind::can_stand_alone`]): after a recovery the user sets a new master password.

use crate::error::VaultError;
#[cfg(doc)]
use crate::slots::SlotKind;
use zeroize::Zeroizing;

/// How many codes a set has.
pub const RECOVERY_CODE_COUNT: usize = 8;

/// Characters of a code (Crockford base32: no I, L, O or U).
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// Characters per code (5 bits each: 100 bits).
const CODE_LEN: usize = 20;
/// Characters per group when shown.
const GROUP: usize = 4;

/// A new random code, formatted for display (`ABCD-EFGH-…`).
pub fn generate_code() -> Result<Zeroizing<String>, VaultError> {
    let mut bytes = Zeroizing::new([0u8; CODE_LEN]);
    getrandom::fill(bytes.as_mut()).map_err(|e| VaultError::Crypto(format!("random: {e}")))?;
    let mut out = Zeroizing::new(String::with_capacity(CODE_LEN + CODE_LEN / GROUP));
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 && i % GROUP == 0 {
            out.push('-');
        }
        // 256 is a multiple of 32: the low five bits are uniform.
        out.push(char::from(ALPHABET[usize::from(b & 31)]));
    }
    Ok(out)
}

/// The code as the slot's factor: upper case, without separators, with the letters people
/// confuse with digits read as those digits (`O` → `0`, `I`/`L` → `1`). `None` when it cannot
/// be a code.
pub fn normalize_code(input: &str) -> Option<Zeroizing<String>> {
    let mut out = Zeroizing::new(String::with_capacity(CODE_LEN));
    for c in input.chars() {
        let c = match c.to_ascii_uppercase() {
            ' ' | '-' | '\t' => continue,
            'O' => '0',
            'I' | 'L' => '1',
            c if ALPHABET.contains(&(c as u8)) && c.is_ascii() => c,
            _ => return None,
        };
        out.push(c);
    }
    (out.len() == CODE_LEN).then_some(out)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn codes_are_random_and_readable() {
        let a = generate_code().unwrap();
        let b = generate_code().unwrap();
        assert_ne!(*a, *b);
        assert_eq!(a.len(), 24);
        assert_eq!(a.split('-').count(), 5);
        assert!(a.chars().all(|c| c == '-' || ALPHABET.contains(&(c as u8))));
    }

    #[test]
    fn typing_mistakes_are_forgiven() {
        let code = "0123-4567-89AB-CDEF-GHJK";
        let n = normalize_code(code).unwrap();
        assert_eq!(n.as_str(), "0123456789ABCDEFGHJK");
        assert_eq!(
            normalize_code(" o123 4567 89ab cdef ghjk ")
                .unwrap()
                .as_str(),
            n.as_str()
        );
        assert_eq!(
            normalize_code("0l23-4567-89AB-CDEF-GHJK").unwrap().as_str(),
            "0123456789ABCDEFGHJK"
        );
        assert!(normalize_code("0123-4567").is_none());
        assert!(normalize_code("0123-4567-89AB-CDEF-GHJU").is_none());
        assert!(normalize_code("0123-4567-89AB-CDEF-GHJÄ").is_none());
    }
}
