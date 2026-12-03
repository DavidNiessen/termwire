// SPDX-License-Identifier: GPL-3.0-or-later
//! Masks secrets in terminal text before it leaves the terminal: for AI agents reading a
//! terminal over MCP, for the local model and for unencrypted `.cast` exports.
//!
//! [`redact`] recognises, without regular expressions (linear in the input):
//!
//! - private key blocks (`-----BEGIN … PRIVATE KEY-----` to the matching `END` line);
//! - well-known token formats by prefix: AWS access key ids, GitHub, GitLab, Slack, Stripe,
//!   Google API keys, npm, Anthropic and OpenAI keys, and JSON Web Tokens;
//! - values assigned to names that say they are secret (`password=`, `DB_PASSWORD: …`,
//!   `"api_key": "…"`, `--token …` is left alone: it is usually a command line to keep);
//! - `Authorization: Bearer …` / `Basic …` headers;
//! - passwords in URLs (`scheme://user:password@host`).
//!
//! Like the risk rating, this is a safety net, not a guarantee: a secret in a format it does
//! not know passes through.

/// What a masked value is replaced with.
pub const MASK: &str = "[redacted]";

/// Inputs longer than this are only scanned up to here; the rest is dropped (it is never
/// passed through unscanned).
const MAX_INPUT: usize = 4 * 1024 * 1024;

/// Extra passes over masked text (see [`redact_counted`]).
const MAX_PASSES: usize = 8;

/// `text` with the secrets it recognises replaced by [`MASK`], and how many were replaced.
#[must_use]
pub fn redact_counted(text: &str) -> (String, usize) {
    let mut end = text.len().min(MAX_INPUT);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let text = &text[..end];
    let mut count = 0;
    let mut out = tokens(&private_keys(text, &mut count), &mut count);
    // Masking can bring another secret to light (a quote masked away turns what follows into
    // a URL with a password, …). Mask again until nothing changes, so that masking masked text
    // changes nothing; each pass only replaces text with masks, so this settles quickly.
    for _ in 0..MAX_PASSES {
        let mut more = 0;
        let next = tokens(&private_keys(&out, &mut more), &mut more);
        if next == out {
            break;
        }
        out = next;
        count += more;
    }
    (out, count)
}

/// `text` with the secrets it recognises replaced by [`MASK`].
#[must_use]
pub fn redact(text: &str) -> String {
    redact_counted(text).0
}

/// Replaces the bodies of PEM private key blocks.
fn private_keys(text: &str, count: &mut usize) -> String {
    const BEGIN: &str = "-----BEGIN ";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find(BEGIN) {
        let after = &rest[i..];
        let Some(head_end) = after[BEGIN.len()..]
            .find("-----")
            .map(|j| j + BEGIN.len() + 5)
        else {
            break;
        };
        let label = &after[BEGIN.len()..head_end - 5];
        if !label.ends_with("PRIVATE KEY") || label.len() > 64 {
            out.push_str(&rest[..i + head_end]);
            rest = &rest[i + head_end..];
            continue;
        }
        out.push_str(&rest[..i + head_end]);
        let footer = format!("-----END {label}-----");
        let body = &after[head_end..];
        *count += 1;
        out.push('\n');
        out.push_str(MASK);
        out.push('\n');
        match body.find(&footer) {
            Some(k) => {
                out.push_str(&footer);
                rest = &body[k + footer.len()..];
            }
            // Cut off (scrolled out, or still being printed): mask everything after it.
            None => return out,
        }
    }
    out.push_str(rest);
    out
}

/// Bytes that can be part of a token.
fn is_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'/' | b'+' | b'=' | b'~')
}

fn all(s: &[u8], f: impl Fn(u8) -> bool) -> bool {
    s.iter().all(|&b| f(b))
}

fn alnum(b: u8) -> bool {
    b.is_ascii_alphanumeric()
}

fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn b64url(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

/// The length of a known secret token at the start of `s` (the prefix is kept), as
/// `(kept, total)`: `s[..kept]` stays, `s[kept..total]` is masked.
fn known_token(s: &[u8]) -> Option<(usize, usize)> {
    let run =
        |from: usize, f: fn(u8) -> bool| s[from..].iter().take_while(|&&b| f(b)).count() + from;
    let prefixed = |prefix: &[u8], f: fn(u8) -> bool, min: usize| -> Option<(usize, usize)> {
        if s.len() >= prefix.len() && s[..prefix.len()] == *prefix {
            let end = run(prefix.len(), f);
            (end - prefix.len() >= min).then_some((prefix.len(), end))
        } else {
            None
        }
    };
    // AWS access key ids: exactly 16 upper-case letters and digits after the prefix.
    for p in [&b"AKIA"[..], b"ASIA", b"AGPA", b"AIDA", b"AROA"] {
        if s.len() >= 20 && s[..4] == *p {
            let body = &s[4..20];
            if all(body, |b| b.is_ascii_uppercase() || b.is_ascii_digit())
                && s.get(20).is_none_or(|&b| !alnum(b))
            {
                return Some((4, 20));
            }
        }
    }
    for (prefix, f, min) in [
        (&b"github_pat_"[..], word as fn(u8) -> bool, 30),
        (b"ghp_", alnum, 30),
        (b"gho_", alnum, 30),
        (b"ghu_", alnum, 30),
        (b"ghs_", alnum, 30),
        (b"ghr_", alnum, 30),
        (b"glpat-", word, 20),
        (b"xoxb-", word, 10),
        (b"xoxp-", word, 10),
        (b"xoxa-", word, 10),
        (b"xoxr-", word, 10),
        (b"xoxs-", word, 10),
        (b"sk_live_", alnum, 16),
        (b"rk_live_", alnum, 16),
        (b"sk_test_", alnum, 16),
        (b"AIza", word, 35),
        (b"npm_", alnum, 36),
        (b"sk-ant-", word, 20),
        (b"sk-proj-", word, 20),
        (b"sk-", word, 32),
    ] {
        if let Some(hit) = prefixed(prefix, f, min) {
            return Some(hit);
        }
    }
    // JSON Web Tokens: three base64url parts, the first a JSON object (`eyJ`).
    if s.starts_with(b"eyJ") {
        let a = run(0, b64url);
        if s.get(a) == Some(&b'.') {
            let b = run(a + 1, b64url);
            if b > a + 1 && s.get(b) == Some(&b'.') {
                let c = run(b + 1, b64url);
                if c > b + 1 && c >= 30 {
                    return Some((0, c));
                }
            }
        }
    }
    None
}

/// Names that say the value after them is a secret (compared without case, as a suffix of
/// the name so that `DB_PASSWORD` and `client_secret` count).
const SECRET_NAMES: &[&str] = &[
    "password",
    "passwd",
    "passphrase",
    "secret",
    "token",
    "apikey",
    "api_key",
    "api-key",
    "access_key",
    "private_key",
    "credentials",
    "auth_token",
];

fn ends_with_secret_name(name: &[u8]) -> bool {
    let lower = name.to_ascii_lowercase();
    SECRET_NAMES.iter().any(|n| lower.ends_with(n.as_bytes()))
}

/// Values that are not secrets: empty, masked already (wholly or in part: once a secret
/// inside is masked, what is left may read as a value of its own), or a variable reference.
fn placeholder(v: &[u8]) -> bool {
    v.len() < 4
        || v.starts_with(b"$")
        || v.starts_with(b"<")
        || v.starts_with(b"%")
        || v.starts_with(b"{{")
        || all(v, |b| b == b'*' || b == b'x' || b == b'X' || b == b'.')
        || v.windows(MASK.len()).any(|w| w == MASK.as_bytes())
}

/// After a secret name at `i` (`=`, `:`, optionally quoted and spaced), where its value starts
/// and the quote that ends it (if any).
fn assignment_value(s: &[u8], mut i: usize) -> Option<(usize, Option<u8>)> {
    // A closing quote of a JSON key.
    if matches!(s.get(i), Some(b'"' | b'\'')) {
        i += 1;
    }
    while s.get(i) == Some(&b' ') {
        i += 1;
    }
    if !matches!(s.get(i), Some(b'=' | b':')) {
        return None;
    }
    i += 1;
    // `==`, `:=`.
    if matches!(s.get(i), Some(b'=')) {
        i += 1;
    }
    while s.get(i) == Some(&b' ') {
        i += 1;
    }
    match s.get(i) {
        Some(&q @ (b'"' | b'\'')) => Some((i + 1, Some(q))),
        Some(_) => Some((i, None)),
        None => None,
    }
}

fn tokens(text: &str, count: &mut usize) -> String {
    let s = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        // Right after a mask is not a word start: it stands for a token glued to what follows
        // (so masking twice changes nothing).
        let at_boundary =
            i == 0 || !(word(s[i - 1]) || s[i - 1] == b'.' || out.ends_with(MASK.as_bytes()));
        if at_boundary {
            if let Some((kept, end)) = known_token(&s[i..]) {
                out.extend_from_slice(&s[i..i + kept]);
                out.extend_from_slice(MASK.as_bytes());
                *count += 1;
                i += end;
                continue;
            }
            // `Bearer <token>` / `Basic <token>` (HTTP authorization headers).
            if let Some(scheme) = [&b"Bearer "[..], b"bearer ", b"Basic "]
                .into_iter()
                .find(|p| s[i..].starts_with(p))
            {
                let from = i + scheme.len();
                let end = from + s[from..].iter().take_while(|&&b| is_token_byte(b)).count();
                if end - from >= 8 {
                    out.extend_from_slice(&s[i..from]);
                    out.extend_from_slice(MASK.as_bytes());
                    *count += 1;
                    i = end;
                    continue;
                }
            }
        }
        // `name=value` / `"name": "value"` where the name says it is secret.
        if at_boundary && (s[i].is_ascii_alphabetic() || s[i] == b'_') {
            let name_end = i + s[i..].iter().take_while(|&&b| word(b) || b == b'.').count();
            let name = &s[i..name_end];
            if ends_with_secret_name(name)
                && let Some((from, quote)) = assignment_value(s, name_end)
            {
                let end = match quote {
                    Some(q) => {
                        from + s[from..]
                            .iter()
                            .take_while(|&&b| b != q && b != b'\n')
                            .count()
                    }
                    None => {
                        from + s[from..]
                            .iter()
                            .take_while(|&&b| !b.is_ascii_whitespace() && b != b',' && b != b';')
                            .count()
                    }
                };
                if !placeholder(&s[from..end]) {
                    out.extend_from_slice(&s[i..from]);
                    out.extend_from_slice(MASK.as_bytes());
                    *count += 1;
                    i = end;
                    continue;
                }
            }
        }
        // `scheme://user:password@host`.
        if s[i..].starts_with(b"://") {
            let from = i + 3;
            let auth_len = s[from..]
                .iter()
                .take_while(|&&b| !matches!(b, b'/' | b'@' | b' ' | b'\n' | b'"' | b'\''))
                .count();
            if s.get(from + auth_len) == Some(&b'@')
                && let Some(colon) = s[from..from + auth_len].iter().position(|&b| b == b':')
                && !placeholder(&s[from + colon + 1..from + auth_len])
            {
                // The user part can hold a token too (`https://ghp_…:x-oauth-basic@`). It has
                // no `/`, so no URL inside it: this goes one level deep.
                out.extend_from_slice(&s[i..from]);
                out.extend_from_slice(tokens(&text[from..from + colon], count).as_bytes());
                out.push(b':');
                out.extend_from_slice(MASK.as_bytes());
                *count += 1;
                i = from + auth_len;
                continue;
            }
        }
        out.push(s[i]);
        i += 1;
    }
    // Only ASCII was inserted and only whole ASCII runs removed, so this stays valid UTF-8.
    String::from_utf8(out).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_known_tokens_and_keeps_their_prefix() {
        assert_eq!(
            redact("key AKIAIOSFODNN7EXAMPLE here"),
            "key AKIA[redacted] here"
        );
        assert_eq!(
            redact("export GH=ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
            "export GH=ghp_[redacted]"
        );
        assert_eq!(
            redact("sk-ant-api03-abcdefghijklmnopqrstuvwxyz"),
            "sk-ant-[redacted]"
        );
        assert_eq!(redact("xoxb-123456789012-abcdefghij"), "xoxb-[redacted]");
        let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
        assert_eq!(redact(&format!("token {jwt}")), "token [redacted]");
    }

    #[test]
    fn leaves_ordinary_text_alone() {
        for s in [
            "ls -la /etc && git status",
            "AKIA is a prefix",
            "ghp_short",
            "sk-1",
            "password:",
            "Enter password: ",
            "PASSWORD=$DB_PASS",
            "token=<your token>",
            "https://example.com/path?q=1",
            "ünïcödé ✓ 漢字",
        ] {
            assert_eq!(redact(s), s, "{s}");
        }
    }

    #[test]
    fn masks_secret_assignments() {
        assert_eq!(
            redact("DB_PASSWORD=hunter22 next"),
            "DB_PASSWORD=[redacted] next"
        );
        assert_eq!(
            redact(r#"{"api_key": "abcd1234efgh", "user": "me"}"#),
            r#"{"api_key": "[redacted]", "user": "me"}"#
        );
        assert_eq!(
            redact("client_secret: s3cr3t-value"),
            "client_secret: [redacted]"
        );
        assert_eq!(redact("token='abc def ghi'"), "token='[redacted]'");
    }

    #[test]
    fn masks_authorization_headers_and_url_passwords() {
        assert_eq!(
            redact("Authorization: Bearer abcdefghijklmnop"),
            "Authorization: Bearer [redacted]"
        );
        assert_eq!(
            redact("git clone https://me:hunter22@example.com/r.git"),
            "git clone https://me:[redacted]@example.com/r.git"
        );
        assert_eq!(redact("ssh://me@example.com"), "ssh://me@example.com");
    }

    #[test]
    fn masks_private_key_blocks() {
        let key = "a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAA\n-----END OPENSSH PRIVATE KEY-----\nb";
        assert_eq!(
            redact(key),
            "a\n-----BEGIN OPENSSH PRIVATE KEY-----\n[redacted]\n-----END OPENSSH PRIVATE KEY-----\nb"
        );
        // Public keys and certificates stay.
        let cert = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
        assert_eq!(redact(cert), cert);
        // A block that is cut off: everything after it goes.
        assert_eq!(
            redact("-----BEGIN RSA PRIVATE KEY-----\nMIIE"),
            "-----BEGIN RSA PRIVATE KEY-----\n[redacted]\n"
        );
    }

    proptest::proptest! {
        #![proptest_config(proptest::prelude::ProptestConfig::with_cases(4000))]

        #[test]
        fn masking_twice_changes_nothing(s in "\\PC{0,200}") {
            let (once, count) = redact_counted(&s);
            if count == 0 {
                proptest::prop_assert_eq!(&once, &s);
            }
            proptest::prop_assert_eq!(redact(&once), once);
        }

        #[test]
        fn fragments_of_secrets_mask_the_same_twice(
            parts in proptest::collection::vec(
                proptest::sample::select(vec![
                    "password", "Token", "api_key", "=", ":", " ", "\"", "'", "\n", ",",
                    "ghp_", "AKIA", "eyJ", ".", "Bearer ", "://", "@", "x", "abcDEF123456",
                    "abcdefghijklmnopqrstuvwxyz0123456789", "-----BEGIN RSA PRIVATE KEY-----",
                    "-----END RSA PRIVATE KEY-----", "sk-ant-", "[redacted]", "$", "<",
                ]),
                0..24,
            ),
        ) {
            let s: String = parts.concat();
            let (once, count) = redact_counted(&s);
            if count == 0 {
                proptest::prop_assert_eq!(&once, &s);
            }
            proptest::prop_assert_eq!(redact(&once), once);
        }

        #[test]
        fn secrets_in_text_are_masked_twice_the_same(
            pre in "[ a-z=:\"]{0,12}",
            key in "(password|token|api_key)",
            sep in "(=|: |=\")",
            val in "[A-Za-z0-9]{4,20}",
        ) {
            let s = format!("{pre}{key}{sep}{val} rest");
            let once = redact(&s);
            proptest::prop_assert_eq!(redact(&once), once);
        }
    }

    #[test]
    fn a_masked_url_password_is_not_masked_again() {
        let once = redact("://password:hunter22@host");
        assert_eq!(once, "://password:[redacted]@host");
        assert_eq!(redact(&once), once);
    }

    #[test]
    fn masks_a_token_in_the_user_part_of_a_url() {
        let once =
            redact("https://ghp_0123456789abcdefghijklmnopqrstuvwxyzAB:x-oauth-basic@github.com");
        assert_eq!(once, "https://ghp_[redacted]:[redacted]@github.com");
        assert_eq!(redact(&once), once);
        // Found by fuzzing: a Slack token before a masked password.
        let input = String::from_utf8_lossy(
            b"g://hu2!xoxb-Axb-AAAA-gA\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xffAA)))))th_\xff\xcdtoken:\xc0N\xd2\x06\xff@--gh\x00 s`\x00",
        )
        .into_owned();
        let once = redact(&input);
        assert!(once.contains("xoxb-[redacted]"), "{once}");
        assert_eq!(redact(&once), once);
    }

    #[test]
    fn what_a_mask_reveals_is_not_masked_again() {
        // Found by the property test below.
        for s in ["://:password=abcDEF123456\",@", "password://:,ghp_@"] {
            let once = redact(s);
            assert_eq!(redact(&once), once, "{s}");
        }
    }

    #[test]
    fn masking_settles_when_a_mask_reveals_a_secret() {
        // Found by fuzzing: the first pass masks a value whose end hid a URL with a password.
        let input = String::from_utf8_lossy(
            b"\\x95uuuuuuuuuuuu;I\\xefuu\\x8auuuuuuuuuuuuuu\\xfe0!ted://\\x8c\\x8c\\x87\\x8capikey=s\\xff\\xff\\xd7\\x8c\\x8c\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\xb6\\x00uuuuuuuuu://E\\x00\\x00\\x00\\x00\\x00\\x00\\x01_\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x01\\x00\\x00\\x00\\x0cte\\x9a\\x00\\x00\\x00\\x00\\x00\\x00s:\\x00\\x00\\x00\\x00\\x00\\x00\\x002\\x95\\x01\\x00e\\x00@:",
        )
        .into_owned();
        let once = redact(&input);
        assert_eq!(redact(&once), once);
    }

    #[test]
    fn counts_what_it_masked() {
        let (_, n) = redact_counted("password=abcdef AKIAIOSFODNN7EXAMPLE");
        assert_eq!(n, 2);
    }

    #[test]
    fn masking_masked_text_again_changes_nothing() {
        // A fuzzer find: a URL with a password appears only once tokens before it are masked.
        let data: &[u8] = &[
            0x3a, 0x2f, 0x2f, 0x5d, 0x0, 0x44, 0x3a, 0x2a, 0x3a, 0x0, 0x61, 0x0, 0x0, 0x0, 0x1a,
            0x74, 0x6f, 0x6b, 0x65, 0x6e, 0x3a, 0x2f, 0x2f, 0x32, 0x0, 0x0, 0x1a, 0x74, 0x6f, 0x6b,
            0x65, 0x6e, 0x3a, 0x2f, 0x2f, 0x32, 0x9, 0x53, 0x30, 0xff, 0xff, 0x2d, 0x3a, 0x9, 0x53,
            0x30, 0xff, 0xff, 0x2d, 0x3a, 0x45, 0xef, 0xbf, 0xbd, 0x3a, 0x40, 0x3a, 0x70, 0x61,
            0x73, 0x73, 0x77, 0x20,
        ];
        let s = String::from_utf8_lossy(data);
        let masked = redact(&s);
        assert_eq!(redact(&masked), masked);
    }
}
