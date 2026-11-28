// SPDX-License-Identifier: GPL-3.0-or-later
//! macOS: there is no system-wide default terminal. Like other Terminal.app alternatives,
//! Vaultport declares `ssh://` and shell script documents in its `Info.plist` and can make
//! itself their default handler through Launch Services.
//!
//! Launch Services is called from JavaScript for Automation (`osascript -l JavaScript`), which
//! bridges the C API without native code in this crate.
// Only tests use the generators on other platforms.
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use crate::launch::types::{OsIntegration, OsIntegrationState};

/// The app's bundle identifier (`identifier` in `tauri.conf.json`).
pub const BUNDLE_ID: &str = "dev.niessen.vaultport";
/// Terminal.app, the system's handler that switching off gives the types back to.
pub const TERMINAL_BUNDLE_ID: &str = "com.apple.Terminal";
/// `.command` and `.tool` (declared by Terminal.app) and `.sh`.
pub const SCRIPT_TYPES: [&str; 2] = ["com.apple.terminal.shell-script", "public.shell-script"];

/// Integrations macOS supports, in display order.
pub const SUPPORTED: [OsIntegration; 2] = [OsIntegration::SshLinks, OsIntegration::ScriptFiles];

/// A JXA script printing the current handlers as JSON: `{"ssh": …, "<uti>": …}`.
pub fn query_script() -> String {
    let types = SCRIPT_TYPES
        .iter()
        .map(|t| format!("r[{t:?}] = role({t:?});"))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "ObjC.import('CoreServices');\n\
         function str(ref) {{\n\
           if (!ref) return '';\n\
           try {{ var s = ObjC.unwrap(ref); if (typeof s === 'string') return s; }} catch (e) {{}}\n\
           try {{ return String(ObjC.unwrap(ObjC.castRefToObject(ref))); }} catch (e) {{ return ''; }}\n\
         }}\n\
         function role(t) {{ return str($.LSCopyDefaultRoleHandlerForContentType($(t), 0xFFFFFFFF)); }}\n\
         var r = {{}};\n\
         r.ssh = str($.LSCopyDefaultHandlerForURLScheme($('ssh')));\n\
         {types}\n\
         JSON.stringify(r);"
    )
}

/// A JXA script making `bundle` the handler of `id`; prints the OSStatus codes.
pub fn set_script(id: OsIntegration, bundle: &str) -> Option<String> {
    let calls = match id {
        OsIntegration::SshLinks => {
            format!("[$.LSSetDefaultHandlerForURLScheme($('ssh'), $({bundle:?}))]")
        }
        OsIntegration::ScriptFiles => format!(
            "[{}]",
            SCRIPT_TYPES
                .iter()
                .map(|t| format!(
                    "$.LSSetDefaultRoleHandlerForContentType($({t:?}), 0xFFFFFFFF, $({bundle:?}))"
                ))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        _ => return None,
    };
    Some(format!(
        "ObjC.import('CoreServices');\nJSON.stringify({calls});"
    ))
}

/// Whether `handler` (a bundle id from Launch Services) is Vaultport.
pub fn is_us(handler: Option<&str>) -> bool {
    handler.is_some_and(|h| h.eq_ignore_ascii_case(BUNDLE_ID))
}

#[cfg(target_os = "macos")]
pub use os::{set, status};

#[cfg(target_os = "macos")]
mod os {
    use super::{
        BUNDLE_ID, OsIntegration, OsIntegrationState, SCRIPT_TYPES, TERMINAL_BUNDLE_ID, is_us,
        query_script, set_script,
    };
    use std::process::Command;

    fn jxa(script: &str) -> Result<String, String> {
        let out = Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", script])
            .output()
            .map_err(|e| format!("could not run osascript: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }

    pub fn status() -> Vec<OsIntegrationState> {
        let handlers: serde_json::Value = jxa(&query_script())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let get = |k: &str| handlers.get(k).and_then(serde_json::Value::as_str);
        vec![
            OsIntegrationState {
                id: OsIntegration::SshLinks,
                enabled: is_us(get("ssh")),
                is_default: None,
            },
            OsIntegrationState {
                id: OsIntegration::ScriptFiles,
                enabled: SCRIPT_TYPES.iter().all(|t| is_us(get(t))),
                is_default: None,
            },
        ]
    }

    pub fn set(id: OsIntegration, enabled: bool) -> Result<(), String> {
        let bundle = if enabled {
            BUNDLE_ID
        } else {
            TERMINAL_BUNDLE_ID
        };
        let script = set_script(id, bundle).ok_or("not available on macOS")?;
        let codes: Vec<i64> = serde_json::from_str(&jxa(&script)?).unwrap_or_default();
        match codes.iter().find(|c| **c != 0) {
            Some(code) => Err(format!("Launch Services returned error {code}")),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_name_the_bundle_and_types() {
        let q = query_script();
        assert!(q.contains("LSCopyDefaultHandlerForURLScheme($('ssh'))"));
        assert!(q.contains(
            r#"r["com.apple.terminal.shell-script"] = role("com.apple.terminal.shell-script");"#
        ));
        let s = set_script(OsIntegration::SshLinks, BUNDLE_ID).expect("ssh script");
        assert!(
            s.contains(r#"LSSetDefaultHandlerForURLScheme($('ssh'), $("dev.niessen.vaultport"))"#)
        );
        let f = set_script(OsIntegration::ScriptFiles, TERMINAL_BUNDLE_ID).expect("files script");
        assert_eq!(
            f.matches("LSSetDefaultRoleHandlerForContentType").count(),
            2
        );
        assert!(f.contains(r#"$("public.shell-script"), 0xFFFFFFFF, $("com.apple.Terminal")"#));
        assert_eq!(set_script(OsIntegration::ContextMenu, BUNDLE_ID), None);
    }

    #[test]
    fn recognises_its_bundle_id() {
        assert!(is_us(Some("dev.niessen.vaultport")));
        assert!(is_us(Some("Dev.Niessen.Vaultport")));
        assert!(!is_us(Some("com.apple.Terminal")));
        assert!(!is_us(None));
    }
}
