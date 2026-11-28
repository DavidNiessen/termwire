// SPDX-License-Identifier: GPL-3.0-or-later
//! `ssh://[user[;params][:password]@]host[:port][/…]` URLs (draft-ietf-secsh-scp-sftp-ssh-uri).
//!
//! Only the user, host and port are used. Passwords, connection parameters, paths, queries and
//! fragments are dropped: a link must never be able to run anything or log in on its own.

use super::types::LaunchRequest;

/// Longest URL accepted.
pub const MAX_URL_LEN: usize = 2048;
/// Longest user name accepted.
const MAX_USER_LEN: usize = 256;

/// Whether `s` starts with the `ssh://` scheme (case-insensitive).
pub fn is_ssh_url(s: &str) -> bool {
    s.get(..6).is_some_and(|p| p.eq_ignore_ascii_case("ssh://"))
}

/// Parses an `ssh://` URL into a connection request.
pub fn parse(url: &str) -> Result<LaunchRequest, String> {
    if url.len() > MAX_URL_LEN {
        return Err("the URL is too long".into());
    }
    if !is_ssh_url(url) {
        return Err("not an ssh:// URL".into());
    }
    if url.chars().any(char::is_control) {
        return Err("the URL contains control characters".into());
    }
    let rest = &url[6..];
    // The authority ends at the path, query or fragment, which are ignored.
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let (userinfo, hostport) = match authority.rsplit_once('@') {
        Some((u, h)) => (Some(u), h),
        None => (None, authority),
    };
    let username = match userinfo {
        Some(u) => user(u)?,
        None => None,
    };
    let (host, port) = host_port(hostport)?;
    core_model::validate_hostname(&host).map_err(|e| e.to_string())?;
    Ok(LaunchRequest::Ssh {
        host,
        port,
        username,
    })
}

/// The user name of `userinfo` (`user;fingerprint=…:password`), percent-decoded.
fn user(userinfo: &str) -> Result<Option<String>, String> {
    let raw = userinfo.split([';', ':']).next().unwrap_or_default();
    if raw.is_empty() {
        return Ok(None);
    }
    let name = percent_decode(raw)?;
    if name.len() > MAX_USER_LEN
        || name
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '/' | ':'))
    {
        return Err(format!("invalid user name {name:?}"));
    }
    Ok(Some(name))
}

fn host_port(hostport: &str) -> Result<(String, Option<u16>), String> {
    let (host, port) = if let Some(rest) = hostport.strip_prefix('[') {
        let (h, after) = rest
            .split_once(']')
            .ok_or("unterminated IPv6 address in the URL")?;
        let port = match after.strip_prefix(':') {
            Some(p) => Some(p),
            None if after.is_empty() => None,
            None => return Err(format!("unexpected {after:?} after the address")),
        };
        // A zone id is written `%25eth0` in URLs.
        let h = h.replacen("%25", "%", 1);
        if !h.contains(':') {
            return Err("only IPv6 addresses may be written in brackets".into());
        }
        (h, port)
    } else {
        match hostport.split_once(':') {
            Some((_, p)) if p.contains(':') => {
                return Err("IPv6 addresses must be written in brackets".into());
            }
            Some((h, p)) => (h.to_owned(), Some(p)),
            None => (hostport.to_owned(), None),
        }
    };
    if host.is_empty() {
        return Err("the URL has no host".into());
    }
    if host.contains('%') && !host.contains(':') {
        return Err("percent-encoded host names are not supported".into());
    }
    let port = match port {
        // `ssh://host:` means the default port.
        None | Some("") => None,
        Some(p) => Some(parse_port(p)?),
    };
    Ok((host, port))
}

fn parse_port(p: &str) -> Result<u16, String> {
    if p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("invalid port {p:?}"));
    }
    match p.parse::<u16>() {
        Ok(n) if n > 0 => Ok(n),
        _ => Err(format!("invalid port {p:?}")),
    }
}

fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or("invalid percent-encoding in the URL")?;
            out.push(hex);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "the URL is not valid UTF-8".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ssh(host: &str, port: Option<u16>, user: Option<&str>) -> LaunchRequest {
        LaunchRequest::Ssh {
            host: host.into(),
            port,
            username: user.map(Into::into),
        }
    }

    #[test]
    fn parses_common_forms() {
        assert_eq!(
            parse("ssh://example.com"),
            Ok(ssh("example.com", None, None))
        );
        assert_eq!(
            parse("ssh://example.com/"),
            Ok(ssh("example.com", None, None))
        );
        assert_eq!(
            parse("ssh://root@10.0.0.1:2222"),
            Ok(ssh("10.0.0.1", Some(2222), Some("root")))
        );
        assert_eq!(
            parse("SSH://Deploy@Host.Example:22/"),
            Ok(ssh("Host.Example", Some(22), Some("Deploy")))
        );
        assert_eq!(parse("ssh://host:"), Ok(ssh("host", None, None)));
    }

    #[test]
    fn parses_ipv6() {
        assert_eq!(parse("ssh://[::1]"), Ok(ssh("::1", None, None)));
        assert_eq!(
            parse("ssh://me@[fd00::1]:2200"),
            Ok(ssh("fd00::1", Some(2200), Some("me")))
        );
        assert_eq!(
            parse("ssh://[fe80::1%25eth0]:22"),
            Ok(ssh("fe80::1%eth0", Some(22), None))
        );
        assert!(parse("ssh://fd00::1").is_err());
        assert!(parse("ssh://[fd00::1").is_err());
        assert!(parse("ssh://[fd00::1]x").is_err());
        assert!(parse("ssh://[example.com]").is_err());
    }

    #[test]
    fn drops_everything_but_user_host_and_port() {
        // Passwords, connection parameters, paths and queries are ignored, never run.
        assert_eq!(
            parse("ssh://admin:hunter2@host/rm%20-rf%20~?cmd=reboot#x"),
            Ok(ssh("host", None, Some("admin")))
        );
        assert_eq!(
            parse("ssh://admin;fingerprint=ssh-dss-c1-b1-30@host:22"),
            Ok(ssh("host", Some(22), Some("admin")))
        );
        assert_eq!(parse("ssh://@host"), Ok(ssh("host", None, None)));
    }

    #[test]
    fn decodes_user_names() {
        // user@domain accounts are written with an encoded @.
        assert_eq!(
            parse("ssh://first.last%40corp@host"),
            Ok(ssh("host", None, Some("first.last@corp")))
        );
        assert_eq!(
            parse("ssh://j%C3%BCrgen@host"),
            Ok(ssh("host", None, Some("jürgen")))
        );
        assert!(parse("ssh://a%20b@host").is_err());
        assert!(parse("ssh://a%0Ab@host").is_err());
        assert!(parse("ssh://a%zzb@host").is_err());
        assert!(parse("ssh://a%ff@host").is_err());
    }

    #[test]
    fn rejects_odd_input() {
        for bad in [
            "",
            "ssh:/host",
            "ssh:host",
            "http://host",
            "ssh://",
            "ssh:///path",
            "ssh://user@",
            "ssh://host:0",
            "ssh://host:65536",
            "ssh://host:22x",
            "ssh://host:-1",
            "ssh://ho st",
            "ssh://ho\nst",
            "ssh://-host",
            "ssh://host%2ecom",
            "ssh://exa_mple..com",
        ] {
            assert!(parse(bad).is_err(), "{bad:?} should be rejected");
        }
        assert!(parse(&format!("ssh://{}", "a".repeat(MAX_URL_LEN))).is_err());
        assert!(parse(&format!("ssh://{}@host", "u".repeat(300))).is_err());
    }
}
