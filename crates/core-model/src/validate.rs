// SPDX-License-Identifier: GPL-3.0-or-later
//! Input validation for user-editable entities.

use crate::entities::{Host, PortForwardRule, Runbook, Snippet};
use crate::error::ModelError;
use crate::{Credential, ForwardKind, Group, HostConfig, Identity};
use std::net::IpAddr;

const MAX_LABEL: usize = 256;
const MAX_HOSTNAME: usize = 253;
const MAX_USERNAME: usize = 256;
const MAX_SCRIPT: usize = 1024 * 1024;

/// Entities that can validate their own invariants before being persisted.
pub trait Validate {
    fn validate(&self) -> Result<(), ModelError>;
}

/// Validates a display label.
pub fn validate_label(label: &str) -> Result<(), ModelError> {
    if label.trim().is_empty() {
        return Err(ModelError::Required { field: "label" });
    }
    if label.chars().count() > MAX_LABEL {
        return Err(ModelError::TooLong {
            field: "label",
            max: MAX_LABEL,
        });
    }
    if label.chars().any(char::is_control) {
        return Err(ModelError::Invalid {
            field: "label",
            reason: "control characters are not allowed".into(),
        });
    }
    Ok(())
}

/// Validates a hostname (RFC 1123, also accepting `_` which is common in internal DNS),
/// an IPv4 address or an IPv6 address (optionally in brackets, optionally with a zone id of
/// letters, digits, `.`, `_` and `-`). Surrounding whitespace is not allowed.
pub fn validate_hostname(host: &str) -> Result<(), ModelError> {
    let h = host.trim();
    if h.is_empty() {
        return Err(ModelError::Required { field: "address" });
    }
    if h != host {
        return Err(ModelError::InvalidHost(host.to_owned()));
    }
    let unbracketed = h
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(h);
    let (without_zone, zone) = match unbracketed.split_once('%') {
        Some((addr, zone)) => (addr, Some(zone)),
        None => (unbracketed, None),
    };
    if let Ok(ip) = without_zone.parse::<IpAddr>() {
        let zone_ok = zone.is_none_or(|z| {
            ip.is_ipv6()
                && !z.is_empty()
                && z.len() <= 64
                && z.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        });
        return if zone_ok {
            Ok(())
        } else {
            Err(ModelError::InvalidHost(h.to_owned()))
        };
    }
    if h.len() > MAX_HOSTNAME {
        return Err(ModelError::InvalidHost(h.to_owned()));
    }
    let ok = h.trim_end_matches('.').split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    });
    if ok {
        Ok(())
    } else {
        Err(ModelError::InvalidHost(h.to_owned()))
    }
}

/// Validates a login name: not empty, at most [`MAX_USERNAME`] characters, no control
/// characters, no whitespace but single spaces inside (Windows accounts such as `John Doe`),
/// and not starting with `-` (which `ssh` and other programs would read as an option).
/// `DOMAIN\user` and `user@realm` are fine.
pub fn validate_username(username: &str) -> Result<(), ModelError> {
    let invalid = |reason: &str| {
        Err(ModelError::Invalid {
            field: "username",
            reason: reason.into(),
        })
    };
    if username.is_empty() {
        return Err(ModelError::Required { field: "username" });
    }
    if username.chars().count() > MAX_USERNAME {
        return Err(ModelError::TooLong {
            field: "username",
            max: MAX_USERNAME,
        });
    }
    if username
        .chars()
        .any(|c| c.is_control() || (c.is_whitespace() && c != ' '))
        || username != username.trim()
        || username.contains("  ")
    {
        return invalid(
            "control characters and whitespace other than single spaces are not allowed",
        );
    }
    if username.starts_with('-') {
        return invalid("must not start with '-'");
    }
    Ok(())
}

/// [`validate_username`] for an optional login name, where empty means none.
fn validate_optional_username(username: Option<&str>) -> Result<(), ModelError> {
    match username {
        Some(u) if !u.is_empty() => validate_username(u),
        _ => Ok(()),
    }
}

/// Validates the login names in `config`: of inline SSH credentials and of Telnet.
fn validate_config_usernames(config: &HostConfig) -> Result<(), ModelError> {
    if let Some(Credential::Inline { username, .. }) = &config.ssh.credential {
        validate_optional_username(username.as_deref())?;
    }
    validate_optional_username(config.telnet.username.as_deref())
}

/// Validates a TCP/UDP port (1-65535).
pub fn validate_port(port: u16) -> Result<(), ModelError> {
    if port == 0 {
        Err(ModelError::InvalidPort("0".into()))
    } else {
        Ok(())
    }
}

fn validate_tags(tags: &[String]) -> Result<(), ModelError> {
    for t in tags {
        if t.trim().is_empty() || t.len() > 64 || t.chars().any(|c| c.is_control() || c == ',') {
            return Err(ModelError::Invalid {
                field: "tags",
                reason: format!("invalid tag {t:?}"),
            });
        }
    }
    Ok(())
}

impl Validate for Host {
    fn validate(&self) -> Result<(), ModelError> {
        validate_label(&self.label)?;
        validate_hostname(&self.address)?;
        validate_tags(&self.tags)?;
        if let Some(p) = self.config.ssh.port {
            validate_port(p)?;
        }
        if let Some(p) = self.config.telnet.port {
            validate_port(p)?;
        }
        if let Some(proxy) = &self.config.ssh.proxy {
            validate_hostname(&proxy.host)?;
            validate_port(proxy.port)?;
        }
        validate_config_usernames(&self.config)?;
        if let Some(env) = &self.config.ssh.env {
            for v in env {
                let valid = !v.name.is_empty()
                    && v.name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_');
                if !valid {
                    return Err(ModelError::Invalid {
                        field: "env",
                        reason: format!("invalid variable name {:?}", v.name),
                    });
                }
            }
        }
        if let Some(chain) = &self.config.ssh.jump_chain
            && chain.contains(&self.id)
        {
            return Err(ModelError::ChainCycle);
        }
        Ok(())
    }
}

impl Validate for Group {
    fn validate(&self) -> Result<(), ModelError> {
        validate_label(&self.label)?;
        if self.parent == Some(self.id) {
            return Err(ModelError::GroupCycle);
        }
        validate_config_usernames(&self.config)
    }
}

impl Validate for Identity {
    fn validate(&self) -> Result<(), ModelError> {
        validate_label(&self.label)?;
        if self.username.trim().is_empty() {
            return Err(ModelError::Required { field: "username" });
        }
        validate_username(&self.username)
    }
}

impl Validate for Snippet {
    fn validate(&self) -> Result<(), ModelError> {
        validate_label(&self.label)?;
        if self.script.is_empty() {
            return Err(ModelError::Required { field: "script" });
        }
        if self.script.len() > MAX_SCRIPT {
            return Err(ModelError::TooLong {
                field: "script",
                max: MAX_SCRIPT,
            });
        }
        validate_tags(&self.tags)
    }
}

/// Most steps a runbook may have.
const MAX_STEPS: usize = 200;

impl Validate for Runbook {
    fn validate(&self) -> Result<(), ModelError> {
        validate_label(&self.label)?;
        validate_tags(&self.tags)?;
        if self.description.len() > MAX_SCRIPT {
            return Err(ModelError::TooLong {
                field: "description",
                max: MAX_SCRIPT,
            });
        }
        if self.steps.is_empty() {
            return Err(ModelError::Required { field: "steps" });
        }
        if self.steps.len() > MAX_STEPS {
            return Err(ModelError::TooLong {
                field: "steps",
                max: MAX_STEPS,
            });
        }
        let total: usize = self.steps.iter().map(|s| s.script.len()).sum();
        if total > MAX_SCRIPT {
            return Err(ModelError::TooLong {
                field: "script",
                max: MAX_SCRIPT,
            });
        }
        for step in &self.steps {
            validate_label(&step.label)?;
            if step.script.trim().is_empty() {
                return Err(ModelError::Required { field: "script" });
            }
            if step.timeout_secs == Some(0) {
                return Err(ModelError::Invalid {
                    field: "timeoutSecs",
                    reason: "must be at least one second".into(),
                });
            }
        }
        Ok(())
    }
}

impl Validate for PortForwardRule {
    fn validate(&self) -> Result<(), ModelError> {
        validate_label(&self.label)?;
        validate_hostname(&self.bind_address)?;
        validate_port(self.bind_port)?;
        if self.kind != ForwardKind::Dynamic {
            let dest = self
                .dest_host
                .as_deref()
                .ok_or(ModelError::Required { field: "destHost" })?;
            validate_hostname(dest)?;
            validate_port(
                self.dest_port
                    .ok_or(ModelError::Required { field: "destPort" })?,
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hostnames() {
        for ok in [
            "example.com",
            "a",
            "my_host.internal",
            "10.0.0.1",
            "::1",
            "[fe80::1%eth0]",
            "fd00::1",
            "example.com.",
        ] {
            assert!(validate_hostname(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "-bad.com",
            "bad-.com",
            "a..b",
            "spaces here",
            "x;rm -rf",
            " example.com",
            "example.com\n",
            "fe80::1%",
            "[fe80::1%eth0;id]",
            "fe80::1%eth0 -oProxyCommand=x",
            "fe80::1%\u{7}",
            "10.0.0.1%eth0",
        ] {
            assert!(validate_hostname(bad).is_err(), "{bad:?}");
        }
        assert!(validate_hostname("fe80::1%en0.1_a-b").is_ok());
    }

    #[test]
    fn usernames() {
        for ok in [
            "root",
            "DOMAIN\\user",
            "user@realm.example",
            "ä-ö_1.x$",
            "John Doe",
        ] {
            assert!(validate_username(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "-oProxyCommand=sh",
            " a",
            "a ",
            "a  b",
            "a\u{a0}b",
            "a\tb",
            "a\nb",
            "a\u{1b}b",
            "a\u{9b}b",
            &"x".repeat(257),
        ] {
            assert!(validate_username(bad).is_err(), "{bad:?}");
        }
        let mut i = Identity {
            id: crate::IdentityId::new(),
            label: "prod".into(),
            username: "deploy".into(),
            password: None,
            keys: Vec::new(),
            created_at: 0,
            updated_at: 0,
        };
        assert!(i.validate().is_ok());
        i.username = "-l root".into();
        assert!(i.validate().is_err());
        let mut h = Host::new("a", "a.example");
        h.config.ssh.credential = Some(Credential::Inline {
            username: Some(String::new()),
            password: None,
            keys: Vec::new(),
        });
        assert!(h.validate().is_ok(), "empty means no username");
        h.config.ssh.credential = Some(Credential::Inline {
            username: Some("-oProxyCommand=sh".into()),
            password: None,
            keys: Vec::new(),
        });
        assert!(h.validate().is_err());
        h.config.ssh.credential = None;
        h.config.telnet.username = Some("admin\r\n".into());
        assert!(h.validate().is_err());
    }

    #[test]
    fn labels() {
        assert!(validate_label("web").is_ok());
        assert!(validate_label("  ").is_err());
        assert!(validate_label("a\u{7}b").is_err());
        assert!(validate_label(&"x".repeat(300)).is_err());
    }

    #[test]
    fn host_cannot_jump_through_itself() {
        let mut h = Host::new("a", "a.example");
        h.config.ssh.jump_chain = Some(vec![h.id]);
        assert_eq!(h.validate(), Err(ModelError::ChainCycle));
    }

    #[test]
    fn runbooks_need_valid_steps() {
        use crate::{Runbook, RunbookId, RunbookStep};
        let step = RunbookStep {
            label: "Uptime".into(),
            script: "uptime".into(),
            confirm: false,
            continue_on_error: false,
            expect: None,
            timeout_secs: None,
        };
        let mut rb = Runbook {
            id: RunbookId::new(),
            label: "Check".into(),
            description: String::new(),
            steps: vec![step.clone()],
            tags: Vec::new(),
            targets: Vec::new(),
            run_count: 0,
            created_at: 0,
            updated_at: 0,
        };
        assert!(rb.validate().is_ok());
        rb.steps[0].script = "  ".into();
        assert!(rb.validate().is_err());
        rb.steps[0] = RunbookStep {
            timeout_secs: Some(0),
            ..step.clone()
        };
        assert!(rb.validate().is_err());
        rb.steps[0] = RunbookStep {
            label: String::new(),
            ..step
        };
        assert!(rb.validate().is_err());
        rb.steps.clear();
        assert!(rb.validate().is_err());
    }
}
