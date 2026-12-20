// SPDX-License-Identifier: GPL-3.0-or-later
//! Parses ad-hoc connection strings typed into the host search box.
//!
//! Accepted forms (a subset of the OpenSSH command line):
//!
//! - `host`, `user@host`, `user@host:2222`, `[::1]:2222`
//! - `ssh user@host -p 2222`, `ssh -p 2222 -l user host`
//! - `ssh -J bastion user@host`, `ssh://user@host:2222`

use crate::error::ModelError;
use crate::validate::{validate_hostname, validate_port, validate_username};
use serde::{Deserialize, Serialize};

/// Result of parsing a quick-connect string.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct QuickConnect {
    pub username: Option<String>,
    pub host: String,
    pub port: Option<u16>,
    /// `-J` jump specification, as typed (`user@bastion:22,other`).
    pub jump: Option<String>,
    /// Remaining command to execute remotely, if any.
    pub command: Option<String>,
}

/// Parses `input` as a quick-connect string. Returns `Ok(None)` when the input does not look
/// like a connection string (e.g. a plain search query with spaces).
pub fn parse_quick_connect(input: &str) -> Result<Option<QuickConnect>, ModelError> {
    let s = input.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if let Some(rest) = s.strip_prefix("ssh://") {
        return parse_target(rest.trim_end_matches('/')).map(Some);
    }
    let tokens = shell_split(s)?;
    let (first, args) = match tokens.split_first() {
        Some((f, a)) => (f.as_str(), a),
        None => return Ok(None),
    };
    if first != "ssh" {
        // A single token that looks like user@host / host:port.
        if tokens.len() == 1 && (first.contains('@') || first.contains(':') || first.contains('.'))
        {
            return parse_target(first).map(Some).or(Ok(None));
        }
        return Ok(None);
    }

    let mut opts = SshOptions::default();
    let mut target = None;
    let mut command = Vec::new();
    // `--` ends the options: the next word is the destination, everything after it the command.
    let mut terminated = false;
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        i += 1;
        if target.is_some() {
            // Like OpenSSH, options may follow the destination until the command starts.
            if terminated || !command.is_empty() || !is_option(a) {
                command.push(a.to_owned());
            } else {
                i = opts.parse(a, args, i)?;
            }
        } else if !terminated && a == "--" {
            terminated = true;
        } else if terminated || !is_option(a) {
            target = Some(a.to_owned());
        } else {
            i = opts.parse(a, args, i)?;
        }
    }
    let SshOptions { port, login, jump } = opts;
    let target = target.ok_or_else(|| ModelError::Parse("missing destination".into()))?;
    let mut qc = parse_target(&target)?;
    if qc.username.is_none() {
        if let Some(l) = &login {
            validate_username(l)?;
        }
        qc.username = login;
    }
    if port.is_some() {
        qc.port = port;
    }
    qc.jump = jump;
    if !command.is_empty() {
        qc.command = Some(command.join(" "));
    }
    Ok(Some(qc))
}

/// Single-letter `ssh` options without a value, from OpenSSH's getopt string (9.x).
const SSH_FLAGS: &str = "46AaCfGgKkMNnqsTtVvXxYy";
/// Single-letter `ssh` options that take a value (`-p 22` or `-p22`).
const SSH_VALUE_OPTIONS: &str = "BbcDEeFIiJLlmOoPpQRSWw";

/// Whether getopt treats `arg` as an option word (`-` alone is an operand).
fn is_option(arg: &str) -> bool {
    arg.len() > 1 && arg.starts_with('-')
}

/// The options of an `ssh` command line that matter for quick connect.
#[derive(Default)]
struct SshOptions {
    port: Option<u16>,
    login: Option<String>,
    jump: Option<String>,
}

impl SshOptions {
    /// Parses the option word `arg` (`-v`, `-p22`, `-vp 22`, `-oKey=value`) the way getopt
    /// does, taking the value from `args[next]` when it is not attached. Returns the index of
    /// the next unread argument.
    fn parse(&mut self, arg: &str, args: &[String], mut next: usize) -> Result<usize, ModelError> {
        let letters = &arg[1..];
        for (pos, opt) in letters.char_indices() {
            if SSH_FLAGS.contains(opt) {
                continue;
            }
            if !SSH_VALUE_OPTIONS.contains(opt) {
                return Err(ModelError::Parse(format!("unknown option -{opt}")));
            }
            let attached = &letters[pos + opt.len_utf8()..];
            let value = if attached.is_empty() {
                let v = args
                    .get(next)
                    .ok_or_else(|| ModelError::Parse(format!("-{opt} needs a value")))?;
                next += 1;
                v.as_str()
            } else {
                attached
            };
            match opt {
                'p' => self.port = Some(parse_port(value)?),
                'l' => self.login = Some(value.to_owned()),
                'J' => self.jump = Some(value.to_owned()),
                _ => {}
            }
            break;
        }
        Ok(next)
    }
}

fn parse_port(s: &str) -> Result<u16, ModelError> {
    let p: u16 = s
        .parse()
        .map_err(|_| ModelError::InvalidPort(s.to_owned()))?;
    validate_port(p)?;
    Ok(p)
}

fn parse_target(t: &str) -> Result<QuickConnect, ModelError> {
    let (user, hostport) = match t.rsplit_once('@') {
        Some((u, h)) if !u.is_empty() => (Some(u.to_owned()), h),
        Some((_, h)) => (None, h),
        None => (None, t),
    };
    let (host, port) = if let Some(rest) = hostport.strip_prefix('[') {
        let (h, after) = rest
            .split_once(']')
            .ok_or_else(|| ModelError::Parse("unterminated IPv6 address".into()))?;
        let port = match after.strip_prefix(':') {
            Some(p) => Some(parse_port(p)?),
            None if after.is_empty() => None,
            None => return Err(ModelError::Parse(format!("unexpected {after:?}"))),
        };
        (h.to_owned(), port)
    } else if hostport.matches(':').count() == 1 {
        let (h, p) = hostport.split_once(':').unwrap_or((hostport, ""));
        (h.to_owned(), Some(parse_port(p)?))
    } else {
        (hostport.to_owned(), None)
    };
    validate_hostname(&host)?;
    if let Some(u) = &user {
        validate_username(u)?;
    }
    Ok(QuickConnect {
        username: user,
        host,
        port,
        jump: None,
        command: None,
    })
}

/// Minimal POSIX-like word splitting supporting single and double quotes and backslashes.
fn shell_split(s: &str) -> Result<Vec<String>, ModelError> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(x) => cur.push(x),
                        None => return Err(ModelError::Parse("unterminated quote".into())),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') => {
                            if let Some(x) = chars.next() {
                                cur.push(x);
                            }
                        }
                        Some(x) => cur.push(x),
                        None => return Err(ModelError::Parse("unterminated quote".into())),
                    }
                }
            }
            '\\' => {
                in_word = true;
                if let Some(x) = chars.next() {
                    cur.push(x);
                }
            }
            c if c.is_whitespace() => {
                if in_word {
                    out.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            c => {
                in_word = true;
                cur.push(c);
            }
        }
    }
    if in_word {
        out.push(cur);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn qc(s: &str) -> QuickConnect {
        parse_quick_connect(s)
            .unwrap_or_else(|e| panic!("{s}: {e}"))
            .unwrap_or_else(|| panic!("{s}: not a connection string"))
    }

    #[test]
    fn parses_common_forms() {
        let a = qc("ssh root@10.0.0.1 -p 2222");
        assert_eq!(a.username.as_deref(), Some("root"));
        assert_eq!(a.host, "10.0.0.1");
        assert_eq!(a.port, Some(2222));

        let b = qc("ssh -p2200 -l admin -J bastion example.com uptime -a");
        assert_eq!(b.username.as_deref(), Some("admin"));
        assert_eq!(b.port, Some(2200));
        assert_eq!(b.jump.as_deref(), Some("bastion"));
        assert_eq!(b.command.as_deref(), Some("uptime -a"));

        let c = qc("deploy@[fd00::1]:22");
        assert_eq!(c.host, "fd00::1");
        assert_eq!(c.port, Some(22));

        let d = qc("ssh://me@host.example:2022/");
        assert_eq!(d.port, Some(2022));
    }

    #[test]
    fn plain_queries_are_not_connections() {
        assert_eq!(parse_quick_connect("prod db").ok().flatten(), None);
        assert_eq!(parse_quick_connect("web").ok().flatten(), None);
        assert_eq!(parse_quick_connect("").ok().flatten(), None);
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse_quick_connect("ssh -p").is_err());
        assert!(parse_quick_connect("ssh -p 99999 host").is_err());
        assert!(parse_quick_connect("ssh 'unterminated").is_err());
        // A login name that ssh would read as an option, or with control characters.
        assert!(parse_quick_connect("ssh -l -oProxyCommand=sh host").is_err());
        assert!(parse_quick_connect("ssh '-oProxyCommand=sh'@host").is_err());
        assert!(parse_quick_connect("ssh 'a\u{1b}b@host'").is_err());
        assert_eq!(
            qc("ssh 'CORP\\me'@host").username.as_deref(),
            Some("CORP\\me")
        );
        assert_eq!(
            qc("ssh me@realm@host").username.as_deref(),
            Some("me@realm")
        );
    }

    #[test]
    fn value_options_do_not_become_the_destination() {
        for opt in [
            "-e", "-S", "-O", "-Q", "-w", "-B", "-I", "-P", "-o", "-E", "-W",
        ] {
            let c = qc(&format!("ssh {opt} /tmp/x me@host"));
            assert_eq!(c.host, "host", "{opt}");
            assert_eq!(c.command, None, "{opt}");
        }
        let c = qc("ssh -S /tmp/ctl host ls");
        assert_eq!(c.host, "host");
        assert_eq!(c.command.as_deref(), Some("ls"));
    }

    #[test]
    fn grouped_short_options() {
        let a = qc("ssh -vp22 host");
        assert_eq!(a.port, Some(22));
        let b = qc("ssh -vAp 2200 -vl admin host");
        assert_eq!(b.port, Some(2200));
        assert_eq!(b.username.as_deref(), Some("admin"));
        let c = qc("ssh -vJbastion host");
        assert_eq!(c.jump.as_deref(), Some("bastion"));
        let d = qc("ssh -4o ServerAliveInterval=5 host -p 2022 uptime");
        assert_eq!(d.host, "host");
        assert_eq!(d.port, Some(2022));
        assert_eq!(d.command.as_deref(), Some("uptime"));
        assert!(parse_quick_connect("ssh -vp").is_err());
        assert!(parse_quick_connect("ssh -Z host").is_err());
    }

    #[test]
    fn double_dash_ends_options() {
        let a = qc("ssh -p 22 -- host -p 33");
        assert_eq!(a.port, Some(22));
        assert_eq!(a.command.as_deref(), Some("-p 33"));
        assert!(parse_quick_connect("ssh -- -oProxyCommand=sh").is_err());
    }
}
