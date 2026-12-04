// SPDX-License-Identifier: GPL-3.0-or-later
//! Which saved password may be sent to which server.
//!
//! A host's sign-in sends its password to the host, so pointing a host (or a group, or an
//! identity it uses) somewhere else is a way to send a saved password there. The UI may be
//! compromised (`docs/security/app-isolation.md`), so this device keeps its own list of the
//! servers each saved password went to with the user's consent, in a device-local document the
//! UI cannot write:
//! - a password typed for a host, group or identity may go where that entity sends it
//!   (recorded when it is saved, `commands::entities`);
//! - when the list is first needed, every pairing in use then is taken as consented to;
//! - any other pairing (another host using an identity, a changed address, a password moved
//!   from one host to another) is confirmed in a native dialog the UI cannot answer, before
//!   the first connection that would send it.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::sessions::resolve::SshPlan;
use crate::state::AppState;
use core_model::{
    Credential, Defaults, Group, Host, HostConfig, Identity, ProxyConfig, Resolver, SecretRef,
};
use std::collections::{BTreeSet, HashSet};
use tauri::{AppHandle, Manager};
use vault::Vault;

/// The device-local settings document with the consented pairings. Reserved: the UI's
/// settings commands cannot read or write it (`commands::entities::validate_settings_name`).
pub const SETTINGS: &str = "passwordRoutes";

/// A saved password and the server (`address:port`) it goes to.
pub type Route = (SecretRef, String);

fn dest(address: &str, port: u16) -> String {
    format!("{address}:{port}")
}

/// The password references in `config` (SSH sign-in, proxy, Telnet log-in).
pub fn config_passwords(config: &HostConfig) -> Vec<SecretRef> {
    let mut out = Vec::new();
    if let Some(Credential::Inline {
        password: Some(p), ..
    }) = &config.ssh.credential
    {
        out.push(*p);
    }
    if let Some(ProxyConfig {
        password: Some(p), ..
    }) = &config.ssh.proxy
    {
        out.push(*p);
    }
    if let Some(p) = config.telnet.password {
        out.push(p);
    }
    out
}

/// Every reference used as a password by a host, group or identity.
pub fn known_passwords(
    hosts: &[Host],
    groups: &[Group],
    identities: &[Identity],
) -> HashSet<SecretRef> {
    hosts
        .iter()
        .flat_map(|h| config_passwords(&h.config))
        .chain(groups.iter().flat_map(|g| config_passwords(&g.config)))
        .chain(identities.iter().filter_map(|i| i.password))
        .collect()
}

/// Where every host sends saved passwords (through its groups and identity): its SSH
/// sign-in and its proxy.
pub fn routes(hosts: &[Host], groups: &[Group], identities: &[Identity]) -> BTreeSet<Route> {
    let resolver = Resolver::new(hosts, groups);
    let mut out = BTreeSet::new();
    for host in hosts {
        let Ok(c) = resolver.resolve(host.id) else {
            continue;
        };
        let ssh = dest(&c.address, c.config.ssh.port.unwrap_or(Defaults::SSH_PORT));
        let password = match &c.config.ssh.credential {
            Some(Credential::Inline { password, .. }) => *password,
            Some(Credential::Identity { id }) => identities
                .iter()
                .find(|i| &i.id == id)
                .and_then(|i| i.password),
            None => None,
        };
        if let Some(p) = password {
            out.insert((p, ssh));
        }
        if let Some(ProxyConfig {
            host,
            port,
            password: Some(p),
            ..
        }) = &c.config.ssh.proxy
        {
            out.insert((*p, dest(host, *port)));
        }
    }
    out
}

/// Where `plan` sends saved passwords: each hop's sign-in and the proxy.
pub fn plan_routes(plan: &SshPlan) -> BTreeSet<Route> {
    let mut out: BTreeSet<Route> = plan
        .hops
        .iter()
        .filter_map(|h| h.password.map(|p| (p, dest(&h.host, h.port))))
        .collect();
    if let Some(ProxyConfig {
        host,
        port,
        password: Some(p),
        ..
    }) = &plan.proxy
    {
        out.insert((*p, dest(host, *port)));
    }
    out
}

/// The consented pairings; the first time, every pairing in use now.
fn consented(v: &mut Vault) -> CmdResult<BTreeSet<Route>> {
    if let Some(doc) = v.get_device_settings(SETTINGS)? {
        return Ok(serde_json::from_value(doc).unwrap_or_default());
    }
    let all = routes(&v.list()?, &v.list()?, &v.list()?);
    save(v, &all)?;
    Ok(all)
}

fn save(v: &mut Vault, routes: &BTreeSet<Route>) -> CmdResult<()> {
    let doc = serde_json::to_value(routes).map_err(|e| CmdError::internal(e.to_string()))?;
    v.put_settings(SETTINGS, &doc, true)?;
    Ok(())
}

/// Records `routes` as consented to.
pub fn approve(v: &mut Vault, routes: impl IntoIterator<Item = Route>) -> CmdResult<()> {
    let mut all = consented(v)?;
    let before = all.len();
    all.extend(routes);
    if all.len() != before {
        save(v, &all)?;
    }
    Ok(())
}

/// Before `plan` connects: asks the user, in a native dialog, before a saved password goes to
/// a server it was not sent to with their consent.
pub async fn ensure(app: &AppHandle, plan: &SshPlan) -> CmdResult<()> {
    let wanted = plan_routes(plan);
    if wanted.is_empty() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let missing: Vec<Route> = state.with_vault(|v| {
        let ok = consented(v)?;
        Ok(wanted.into_iter().filter(|r| !ok.contains(r)).collect())
    })?;
    if missing.is_empty() {
        return Ok(());
    }
    let servers: BTreeSet<&str> = missing.iter().map(|(_, d)| d.as_str()).collect();
    let servers = servers.into_iter().collect::<Vec<_>>().join(", ");
    let message = format!(
        "Connecting to “{}” sends a saved password to {servers}, where this device has not \
         sent it before (a changed address, or a password or identity that another host uses).\
         \n\nAllow this only if you made that change yourself.",
        plan.label
    );
    if !crate::confirm::native_confirm(app, "Send a saved password?", &message, "Send").await {
        return Err(CmdError::new(
            ErrorCode::Cancelled,
            "not connected: sending the saved password there was not allowed",
        ));
    }
    state.with_vault(|v| approve(v, missing))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use core_model::{GroupId, HostId, IdentityId};

    fn host(address: &str, group: Option<GroupId>, credential: Option<Credential>) -> Host {
        let mut h: Host = serde_json::from_value(serde_json::json!({
            "id": HostId::new(),
            "label": address,
            "address": address,
        }))
        .unwrap();
        h.group = group;
        h.config.ssh.credential = credential;
        h
    }

    fn inline(p: SecretRef) -> Option<Credential> {
        Some(Credential::Inline {
            username: None,
            password: Some(p),
            keys: Vec::new(),
        })
    }

    #[test]
    fn routes_follow_groups_identities_and_ports() {
        let (a, b) = (SecretRef::new(), SecretRef::new());
        let identity: Identity = serde_json::from_value(serde_json::json!({
            "id": IdentityId::new(), "label": "ops", "username": "ops", "password": b,
        }))
        .unwrap();
        let mut group: Group = serde_json::from_value(serde_json::json!({
            "id": GroupId::new(), "label": "prod",
        }))
        .unwrap();
        group.config.ssh.credential = Some(Credential::Identity { id: identity.id });
        let mut direct = host("db", None, inline(a));
        direct.config.ssh.port = Some(2222);
        let grouped = host("web", Some(group.id), None);
        let hosts = [direct, grouped];
        let groups = [group];
        let identities = [identity];
        let r = routes(&hosts, &groups, &identities);
        assert_eq!(
            r,
            BTreeSet::from([(a, "db:2222".to_owned()), (b, "web:22".to_owned())])
        );
        assert_eq!(
            known_passwords(&hosts, &groups, &identities),
            HashSet::from([a, b])
        );
    }

    #[test]
    fn moving_a_host_is_a_new_route() {
        let p = SecretRef::new();
        let before = routes(&[host("prod", None, inline(p))], &[], &[]);
        let after = routes(&[host("attacker.example", None, inline(p))], &[], &[]);
        assert!(after.iter().all(|r| !before.contains(r)));
    }
}
