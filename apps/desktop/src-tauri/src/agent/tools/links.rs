// SPDX-License-Identifier: GPL-3.0-or-later
//! Links that `tw open URL` and `termwire-browser` (the `$BROWSER` of SSH sessions) ask to
//! open in the browser of this device.
//!
//! A program on a server chooses them, so opening one asks first, with the whole link on
//! screen (checked and in ASCII by [`term_intel::link`]): **Open**, **Open and allow for this
//! host** (links of that host open without asking until the vault locks, in every terminal of
//! it) or **Cancel**; for a saved host, **Always** keeps that in the settings. A local shell
//! does not ask: programs on this device can open the browser themselves. Without asking, a
//! host opens at most a few links in a row (see [`crate::agent::AgentState::take_links`]);
//! past that it asks again. Every link is recorded in the activity log.

use serde_json::{Value, json};
use tauri::Manager;
use term_intel::link::Link;

use super::{AgentHandler, Caller, cmd_err};
use crate::agent::{
    AgentApprovalRequest, AgentDecision, ApprovalOrigin, AuditEntry, AuditOutcome, LinkApproval,
    LinkView, now_ms,
};
use crate::sessions::SessionManager;
use crate::state::AppState;

/// The tool name in approvals, grants and the activity log.
pub(crate) const TOOL: &str = "open_link";

impl AgentHandler {
    /// Opens `links` for `tw` in the terminal of `caller` (see the [module docs](self)).
    pub(crate) async fn open_links(
        &self,
        caller: &Caller,
        links: Vec<Link>,
    ) -> Result<Value, String> {
        let Some(origin) = caller.terminal.as_ref() else {
            return Err("links are opened for terminals only".into());
        };
        let settings = self.state.settings();
        if !settings.open_links {
            return Err(
                "opening links from terminals was turned off by the user (Settings → AI agents)"
                    .into(),
            );
        }
        let Some((info, _)) = self.app.state::<SessionManager>().get(&origin.id) else {
            return Err("the terminal closed".into());
        };
        let urls: Vec<&str> = links.iter().map(|l| l.url.as_str()).collect();
        let mut entry = AuditEntry {
            id: uuid::Uuid::now_v7().to_string(),
            at: now_ms(),
            client: caller.client.clone(),
            tool: TOOL.to_owned(),
            host: Some(origin.host.clone().unwrap_or_else(|| origin.label.clone())),
            summary: urls.join(" "),
            outcome: AuditOutcome::Error,
            message: None,
        };
        if let Err(e) = self.app.state::<AppState>().with_vault(|_| Ok(())) {
            let msg = cmd_err(&e);
            entry.message = Some(msg.clone());
            self.state.record(&self.app, entry);
            return Err(msg);
        }
        let local = info.kind == "local";
        // "Allow for this host" covers every terminal of a saved host until the vault locks;
        // for a connection without a saved host, this terminal.
        let (grant, scope) = match &info.host_id {
            Some(h) => (
                (0, TOOL.to_owned(), format!("host:{h}")),
                format!("host:{h}"),
            ),
            None => (
                (
                    caller.connection,
                    TOOL.to_owned(),
                    format!("terminal:{}", origin.id),
                ),
                format!("terminal:{}", origin.id),
            ),
        };
        let always = info
            .host_id
            .as_ref()
            .is_some_and(|h| settings.link_hosts.contains(h));
        let allowed = local || always || self.state.granted(&grant);
        // Allowed links still ask when a host opens many in a short time.
        if !(allowed && self.state.take_links(&scope, links.len())) {
            let request = AgentApprovalRequest {
                id: String::new(),
                client: caller.client.clone(),
                tool: TOOL.to_owned(),
                title: if links.len() == 1 {
                    "Open link".into()
                } else {
                    format!("Open {} links", links.len())
                },
                host: origin.host.clone(),
                details: urls.join("\n"),
                destructive: false,
                origin: Some(ApprovalOrigin {
                    session_id: origin.id.clone(),
                    terminal: origin.label.clone(),
                    host: origin.host.clone(),
                }),
                link: Some(LinkApproval {
                    links: links.iter().map(view).collect(),
                    remote: !local,
                    can_always: info.host_id.is_some(),
                }),
            };
            match self.state.ask(&self.app, caller.connection, request).await {
                Ok(AgentDecision::Deny) => {
                    entry.outcome = AuditOutcome::Denied;
                    self.state.record(&self.app, entry);
                    return Err(
                        "The link was not opened: the user cancelled it in Termwire.".into(),
                    );
                }
                Ok(AgentDecision::AllowOnce) => {}
                Ok(AgentDecision::AllowSession) => self.state.grant(grant),
                Ok(AgentDecision::AllowAlways) => {
                    self.state.grant(grant);
                    if let Some(h) = &info.host_id
                        && let Err(e) = self.state.allow_links_always(h)
                    {
                        log::warn!("could not keep the links of host {h} allowed: {e:?}");
                    }
                }
                Err(e) => {
                    entry.outcome = AuditOutcome::Denied;
                    entry.message = Some(e.to_owned());
                    self.state.record(&self.app, entry);
                    return Err(e.into());
                }
            }
        }
        let mut opened = Vec::new();
        for link in &links {
            if let Err(e) = open(&self.app, &link.url) {
                let msg = format!("the browser could not open {}: {e}", link.url);
                entry.message = Some(msg.clone());
                self.state.record(&self.app, entry);
                return Err(msg);
            }
            opened.push(link.url.clone());
        }
        entry.outcome = AuditOutcome::Ok;
        self.state.record(&self.app, entry);
        Ok(json!({ "opened": opened }))
    }
}

fn view(l: &Link) -> LinkView {
    LinkView {
        url: l.url.clone(),
        site: l.site.clone(),
        scheme: l.scheme.to_owned(),
        idn: l.idn,
        loopback: l.loopback,
    }
}

/// Opens `url` with the system's handler for it: the default browser (or mail program), also
/// on phones and tablets.
fn open(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}
