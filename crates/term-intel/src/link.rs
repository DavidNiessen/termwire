// SPDX-License-Identifier: GPL-3.0-or-later
//! Links that `tw open URL` (and `$BROWSER` in a terminal) asks Termwire to open in the
//! browser of the device it runs on.
//!
//! The text comes from a program in the terminal, maybe on a server, so it is untrusted:
//! [`parse_link`] takes only `http`, `https` and `mailto` links of at most
//! [`MAX_LINK_BYTES`], without spaces, control characters or a user name and password, and
//! returns them in the form the browser gets and the user sees: ASCII only, with an
//! internationalised host name in punycode (`xn--…`) and other characters percent-encoded, so
//! that look-alike letters and invisible characters cannot hide where a link goes.

use url::{Host, Url};

/// The longest link (as given, and as it is opened).
pub const MAX_LINK_BYTES: usize = 8 * 1024;
/// The most links one `tw open` opens.
pub const MAX_LINKS: usize = 8;

/// A link checked by [`parse_link`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// What the browser opens: ASCII, normalised (`HTTPS://Example.COM` is
    /// `https://example.com/`).
    pub url: String,
    /// `http`, `https` or `mailto`.
    pub scheme: &'static str,
    /// Where it goes: the host (with a port other than the scheme's), or a mail link's
    /// recipients (may be empty: a new mail).
    pub site: String,
    /// The host name has international characters (or is written in punycode).
    pub idn: bool,
    /// The host is this device's own (`localhost`, `127.0.0.1`, `::1`, …): on a server, the
    /// program meant the server, which the browser does not reach without forwarding a port.
    pub loopback: bool,
}

/// Why a link is not opened (the message `tw` prints).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkError {
    Empty,
    TooLong,
    /// Spaces, control or invisible characters.
    Characters,
    /// Not a URL at all.
    Invalid(String),
    /// Another scheme (`file`, `javascript`, `ssh`, …).
    Scheme(String),
    /// An `http(s)` link without a host.
    NoHost,
    /// A user name or password in the link (`https://user:pass@host`).
    Credentials,
}

impl std::fmt::Display for LinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty => f.write_str("the link is empty"),
            Self::TooLong => write!(f, "the link is longer than {} KiB", MAX_LINK_BYTES / 1024),
            Self::Characters => f.write_str(
                "the link has spaces, control or invisible characters (encode them as %XX)",
            ),
            Self::Invalid(s) => write!(f, "'{s}' is not a link"),
            Self::Scheme(s) => write!(
                f,
                "only http, https and mailto links open in the browser, not {s}: links"
            ),
            Self::NoHost => f.write_str("the link names no site"),
            Self::Credentials => {
                f.write_str("links with a user name or password in them are not opened")
            }
        }
    }
}

impl std::error::Error for LinkError {}

/// Whether `s` starts with a scheme and `://` (`https://…`, `file://…`), or is a `mailto:`
/// link: what `tw open` takes as a link rather than a file name.
#[must_use]
pub fn looks_like_link(s: &str) -> bool {
    let Some((scheme, _)) = s.split_once(':') else {
        return false;
    };
    let mut bytes = scheme.bytes();
    let scheme_ok = bytes.next().is_some_and(|b| b.is_ascii_alphabetic())
        && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));
    scheme_ok && (s[scheme.len()..].starts_with("://") || scheme.eq_ignore_ascii_case("mailto"))
}

/// Characters a link may not carry as they are: whitespace, controls, and the invisible ones
/// that change how text around them looks (bidirectional marks, zero-width characters).
fn hidden(c: char) -> bool {
    c.is_whitespace()
        || c.is_control()
        || matches!(
            c,
            '\u{00ad}'
                | '\u{034f}'
                | '\u{061c}'
                | '\u{115f}'
                | '\u{1160}'
                | '\u{17b4}'
                | '\u{17b5}'
                | '\u{180e}'
                | '\u{200b}'..='\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}'
                | '\u{3164}'
                | '\u{fe00}'..='\u{fe0f}'
                | '\u{feff}'
                | '\u{ffa0}'
                | '\u{fff0}'..='\u{fffb}'
        )
}

/// `s` for a message: at most 80 characters, hidden ones as `?`.
fn shown(s: &str) -> String {
    let mut out: String = s
        .chars()
        .take(80)
        .map(|c| if hidden(c) && c != ' ' { '?' } else { c })
        .collect();
    if s.chars().nth(80).is_some() {
        out.push('…');
    }
    out
}

/// Checks a link for the browser (see the [module docs](self)).
///
/// # Errors
///
/// [`LinkError`] for anything but an `http`, `https` or `mailto` link of at most
/// [`MAX_LINK_BYTES`], with a host (web links), without credentials and hidden characters.
pub fn parse_link(raw: &str) -> Result<Link, LinkError> {
    if raw.is_empty() {
        return Err(LinkError::Empty);
    }
    if raw.len() > MAX_LINK_BYTES {
        return Err(LinkError::TooLong);
    }
    // The URL parser drops tabs and line breaks and trims spaces without a word: refused
    // here, so that the link opened is the link given.
    if raw.chars().any(hidden) {
        return Err(LinkError::Characters);
    }
    let url = Url::parse(raw).map_err(|_| match raw.split_once(':') {
        Some((scheme, _)) if looks_like_link(raw) && !known(scheme) => {
            LinkError::Scheme(shown(&scheme.to_ascii_lowercase()))
        }
        _ => LinkError::Invalid(shown(raw)),
    })?;
    let scheme = match url.scheme() {
        "http" => "http",
        "https" => "https",
        "mailto" => "mailto",
        other => return Err(LinkError::Scheme(shown(other))),
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err(LinkError::Credentials);
    }
    let (site, idn, loopback) = if scheme == "mailto" {
        // Recipients, up to the query (`?subject=…`), as the parser encoded them.
        (url.path().to_owned(), false, false)
    } else {
        let host = url.host().ok_or(LinkError::NoHost)?;
        let (name, idn, loopback) = match host {
            Host::Domain(d) => {
                if d.is_empty() {
                    return Err(LinkError::NoHost);
                }
                let idn = d.split('.').any(|l| l.starts_with("xn--"));
                let lower = d.trim_end_matches('.');
                let loopback = lower == "localhost" || lower.ends_with(".localhost");
                (d.to_owned(), idn, loopback)
            }
            Host::Ipv4(ip) => (
                ip.to_string(),
                false,
                ip.is_loopback() || ip.is_unspecified(),
            ),
            Host::Ipv6(ip) => (
                format!("[{ip}]"),
                false,
                ip.is_loopback() || ip.is_unspecified(),
            ),
        };
        let site = match url.port() {
            Some(p) => format!("{name}:{p}"),
            None => name,
        };
        (site, idn, loopback)
    };
    let text = url.as_str();
    // The parser percent-encodes: anything else is a parser this code does not expect.
    if text.len() > MAX_LINK_BYTES || !text.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(LinkError::Characters);
    }
    Ok(Link {
        url: text.to_owned(),
        scheme,
        site,
        idn,
        loopback,
    })
}

fn known(scheme: &str) -> bool {
    ["http", "https", "mailto"]
        .iter()
        .any(|k| k.eq_ignore_ascii_case(scheme))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn web_links_are_normalised() {
        let l = parse_link("HTTPS://GitHub.com/login/device?code=AB-12#x").unwrap();
        assert_eq!(l.url, "https://github.com/login/device?code=AB-12#x");
        assert_eq!((l.scheme, l.site.as_str()), ("https", "github.com"));
        assert!(!l.idn && !l.loopback);
        let l = parse_link("http://example.com:8080").unwrap();
        assert_eq!(
            (l.url.as_str(), l.site.as_str()),
            ("http://example.com:8080/", "example.com:8080")
        );
        // The scheme's own port is left out.
        assert_eq!(parse_link("https://a.b:443/").unwrap().site, "a.b");
        // Non-ASCII in the path, query and fragment is percent-encoded.
        let l = parse_link("https://example.com/ä?q=ö#ü").unwrap();
        assert_eq!(l.url, "https://example.com/%C3%A4?q=%C3%B6#%C3%BC");
    }

    #[test]
    fn international_hosts_show_in_punycode() {
        let l = parse_link("https://bücher.example/").unwrap();
        assert_eq!(l.url, "https://xn--bcher-kva.example/");
        assert_eq!(l.site, "xn--bcher-kva.example");
        assert!(l.idn);
        // A Cyrillic "а" in a name that looks like "apple".
        let l = parse_link("https://\u{0430}pple.com/").unwrap();
        assert!(l.site.starts_with("xn--") && l.idn, "{}", l.site);
        assert!(parse_link("https://xn--bcher-kva.example/").unwrap().idn);
    }

    #[test]
    fn loopback_hosts_are_noted() {
        for raw in [
            "http://localhost:3000/cb",
            "http://LOCALHOST./",
            "http://app.localhost/",
            "http://127.0.0.1:8080",
            "http://[::1]:9000/",
            "http://0.0.0.0:5173/",
        ] {
            assert!(parse_link(raw).unwrap().loopback, "{raw}");
        }
        assert_eq!(parse_link("http://[::1]:9000/").unwrap().site, "[::1]:9000");
        assert!(!parse_link("http://10.0.0.1/").unwrap().loopback);
    }

    #[test]
    fn mail_links() {
        let l = parse_link("mailto:ops@example.com?subject=Hi%20there").unwrap();
        assert_eq!(l.scheme, "mailto");
        assert_eq!(l.site, "ops@example.com");
        assert_eq!(l.url, "mailto:ops@example.com?subject=Hi%20there");
        assert_eq!(parse_link("MAILTO:a@b.c").unwrap().url, "mailto:a@b.c");
    }

    #[test]
    fn other_schemes_are_refused() {
        for (raw, scheme) in [
            ("file:///etc/passwd", "file"),
            ("javascript://x/%0aalert(1)", "javascript"),
            ("ssh://host", "ssh"),
            ("vscode://file/x", "vscode"),
            ("data://text/html,x", "data"),
            ("FTP://example.com", "ftp"),
        ] {
            assert_eq!(
                parse_link(raw),
                Err(LinkError::Scheme(scheme.into())),
                "{raw}"
            );
        }
        assert_eq!(
            parse_link("javascript:alert(1)"),
            Err(LinkError::Scheme("javascript".into()))
        );
        assert!(
            parse_link("file:///x")
                .unwrap_err()
                .to_string()
                .contains("only http, https and mailto")
        );
    }

    #[test]
    fn bad_links_are_refused() {
        assert_eq!(parse_link(""), Err(LinkError::Empty));
        assert_eq!(
            parse_link(&format!("https://a.b/{}", "x".repeat(MAX_LINK_BYTES))),
            Err(LinkError::TooLong)
        );
        // Percent-encoding may make a link longer than the limit.
        let wide = format!("https://a.b/{}", "ä".repeat(MAX_LINK_BYTES / 3));
        assert_eq!(parse_link(&wide), Err(LinkError::Characters));
        for raw in [
            "https://a.b/x y",
            " https://a.b/",
            "https://a.b/\n",
            "https://a\t.b/",
            "https://a.b/\u{1b}[2J",
            "https://a.b/\u{202e}fdp.exe",
            "https://exa\u{200b}mple.com/",
            "https://a.b/\u{7f}",
        ] {
            assert_eq!(parse_link(raw), Err(LinkError::Characters), "{raw:?}");
        }
        assert_eq!(
            parse_link("https://github.com@evil.example/"),
            Err(LinkError::Credentials)
        );
        assert_eq!(
            parse_link("https://u:p@evil.example/"),
            Err(LinkError::Credentials)
        );
        assert_eq!(
            parse_link("http://"),
            Err(LinkError::Invalid("http://".into()))
        );
        assert!(matches!(
            parse_link("notes.txt"),
            Err(LinkError::Invalid(_))
        ));
        assert!(matches!(
            parse_link("https://[::1"),
            Err(LinkError::Invalid(_))
        ));
    }

    #[test]
    fn links_are_told_from_file_names() {
        for s in [
            "https://a.b",
            "HTTP://x",
            "file:///x",
            "git+ssh://h/r",
            "mailto:a@b",
            "MailTo:",
        ] {
            assert!(looks_like_link(s), "{s}");
        }
        for s in [
            "notes.txt",
            "C:\\x",
            "src/main.rs:12",
            "app.py:42:7",
            "a:b",
            "1http://x",
            "://x",
            "",
            "http:/x",
        ] {
            assert!(!looks_like_link(s), "{s}");
        }
    }

    proptest::proptest! {
        /// As the fuzz target: whatever is taken is ASCII without spaces or controls, within the
        /// limit, and taken again it is the same link.
        #[test]
        fn taken_links_are_plain_and_stable(
            s in "(https?|mailto|file|HTTP)(://|:)[a-zA-Z0-9äöü\u{430}.:@/?#%\\[\\] \t\u{202e}-]{0,40}"
        ) {
            if let Ok(l) = parse_link(&s) {
                proptest::prop_assert!(l.url.len() <= MAX_LINK_BYTES);
                proptest::prop_assert!(l.url.bytes().all(|b| b.is_ascii_graphic()));
                proptest::prop_assert!(l.url.starts_with(l.scheme));
                proptest::prop_assert_eq!(parse_link(&l.url).map(|a| a.url), Ok(l.url));
            }
        }
    }

    #[test]
    fn messages_hide_control_characters() {
        let Err(LinkError::Invalid(s)) = parse_link(&format!("nope{}", "x".repeat(100))) else {
            panic!()
        };
        assert_eq!(s.chars().count(), 81);
        assert_eq!(shown("a\u{1b}b"), "a?b");
    }
}
