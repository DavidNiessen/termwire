// SPDX-License-Identifier: GPL-3.0-or-later
//! macOS: there is no system-wide default terminal. Like other Terminal.app alternatives,
//! Termwire declares `ssh://` and shell script documents in its `Info.plist` and can make
//! itself their default handler through Launch Services.
//!
//! The same goes for the file types the editor opens: `Info.plist` lists them as documents
//! (rank `Alternate`, so Termwire is in "Open With" but never takes a type by itself), and the
//! settings make Termwire their default. The handler each type had before is remembered, and
//! switching off gives it back (or TextEdit, Preview or QuickTime Player when none was set).
//!
//! Launch Services is called from JavaScript for Automation (`osascript -l JavaScript`), which
//! bridges the C API without native code in this crate.
// Only tests use the generators on other platforms.
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use super::file_types::{self, FileGroup};
use crate::launch::types::{
    FileAssociation, FileAssociationState, OsIntegration, OsIntegrationState,
};
use std::collections::BTreeMap;

/// The app's bundle identifier (`identifier` in `tauri.conf.json`).
pub const BUNDLE_ID: &str = "dev.niessen.termwire";
/// Terminal.app, the system's handler that switching off gives the types back to.
pub const TERMINAL_BUNDLE_ID: &str = "com.apple.Terminal";
/// `.command` and `.tool` (declared by Terminal.app) and `.sh`.
pub const SCRIPT_TYPES: [&str; 2] = ["com.apple.terminal.shell-script", "public.shell-script"];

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

/// Content types no file group claims, even if an extension maps to them: scripts run in a
/// terminal (the "Open shell scripts" setting), web pages, programs and folders.
pub const NEVER_CLAIMED: [&str; 7] = [
    "public.shell-script",
    "com.apple.terminal.shell-script",
    "public.html",
    "public.executable",
    "com.apple.bundle",
    "com.apple.package",
    "public.directory",
];

/// The key of a group in the scripts' JSON (as in the IPC types).
pub fn group_key(id: FileAssociation) -> &'static str {
    match id {
        FileAssociation::Text => "text",
        FileAssociation::Markdown => "markdown",
        FileAssociation::Data => "data",
        FileAssociation::Images => "images",
        FileAssociation::Media => "media",
        FileAssociation::Pdf => "pdf",
        FileAssociation::OpenWithMenu => "openWithMenu",
    }
}

/// The type every content type of a group must conform to (`None`: any text-like type).
pub fn required_type(id: FileAssociation) -> Option<&'static str> {
    match id {
        FileAssociation::Images => Some("public.image"),
        FileAssociation::Media => Some("public.audiovisual-content"),
        FileAssociation::Pdf => Some("com.adobe.pdf"),
        _ => None,
    }
}

/// The system app a group's types go back to when no previous handler is known.
pub fn fallback_handler(id: FileAssociation) -> &'static str {
    match id {
        FileAssociation::Images | FileAssociation::Pdf => "com.apple.Preview",
        FileAssociation::Media => "com.apple.QuickTimePlayerX",
        _ => "com.apple.TextEdit",
    }
}

/// A JXA script printing, per group, the content types of its extensions with their current
/// handlers: `{"text": [["public.plain-text", "com.apple.TextEdit"], …], …}`. The first type is
/// the group's main one. Extensions are looked up at run time (an app may declare a type for
/// them, else macOS makes up a dynamic `dyn.…` one); declared types of another kind than the
/// group's (`.ts` is also an MPEG stream) and [`NEVER_CLAIMED`] types are skipped.
pub fn file_query_script(groups: &[FileGroup]) -> String {
    let media: Vec<&str> = file_types::GROUPS
        .iter()
        .filter_map(|g| required_type(g.id))
        .collect();
    let spec = groups
        .iter()
        .map(|g| {
            format!(
                "{:?}: {{exts: {:?}, need: {}}}",
                group_key(g.id),
                g.extensions,
                required_type(g.id).map_or("null".into(), |t| format!("{t:?}")),
            )
        })
        .collect::<Vec<_>>()
        .join(",\n");
    let never = NEVER_CLAIMED;
    format!(
        "ObjC.import('CoreServices');\n\
         function str(ref) {{\n\
           if (!ref) return '';\n\
           try {{ var s = ObjC.unwrap(ref); if (typeof s === 'string') return s; }} catch (e) {{}}\n\
           try {{ return String(ObjC.unwrap(ObjC.castRefToObject(ref))); }} catch (e) {{ return ''; }}\n\
         }}\n\
         function role(t) {{ return str($.LSCopyDefaultRoleHandlerForContentType($(t), 0xFFFFFFFF)); }}\n\
         function typeOf(ext) {{ return str($.UTTypeCreatePreferredIdentifierForTag($('public.filename-extension'), $(ext), null)); }}\n\
         function is(u, t) {{ return !!$.UTTypeConformsTo($(u), $(t)); }}\n\
         var never = {never:?};\n\
         var media = {media:?};\n\
         var groups = {{\n{spec}\n}};\n\
         var r = {{}};\n\
         Object.keys(groups).forEach(function (g) {{\n\
           var seen = {{}}, out = [], need = groups[g].need;\n\
           groups[g].exts.forEach(function (ext) {{\n\
             var u = typeOf(ext);\n\
             if (!u || seen[u]) return;\n\
             seen[u] = true;\n\
             if (never.some(function (t) {{ return is(u, t); }})) return;\n\
             var dyn = u.indexOf('dyn.') === 0;\n\
             if (!dyn && (need ? !is(u, need) : media.some(function (t) {{ return is(u, t); }}))) return;\n\
             out.push([u, role(u)]);\n\
           }});\n\
           r[g] = out;\n\
         }});\n\
         JSON.stringify(r);"
    )
}

/// Content types and their handlers per group key, from [`file_query_script`]'s output.
pub fn parse_file_handlers(json: &str) -> BTreeMap<String, Vec<(String, String)>> {
    serde_json::from_str(json).unwrap_or_default()
}

/// A JXA script making each type's paired bundle its handler; prints the OSStatus codes.
pub fn file_set_script(handlers: &[(String, String)]) -> String {
    let calls = handlers
        .iter()
        .map(|(t, b)| {
            format!("$.LSSetDefaultRoleHandlerForContentType($({t:?}), 0xFFFFFFFF, $({b:?}))")
        })
        .collect::<Vec<_>>()
        .join(",\n");
    format!("ObjC.import('CoreServices');\nJSON.stringify([{calls}]);")
}

/// Before Termwire takes over `current` (type, handler) pairs: remembers each type's handler,
/// unless it is Termwire or none.
pub fn remember_handlers(store: &mut BTreeMap<String, String>, current: &[(String, String)]) {
    for (t, h) in current {
        if !h.is_empty() && !is_us(Some(h)) {
            store.insert(t.clone(), h.clone());
        }
    }
}

/// What switching a group off sets: each type Termwire handles goes back to its remembered
/// handler, or to `fallback`.
pub fn restore_plan(
    current: &[(String, String)],
    store: &BTreeMap<String, String>,
    fallback: &str,
) -> Vec<(String, String)> {
    current
        .iter()
        .filter(|(_, h)| is_us(Some(h)))
        .map(|(t, _)| {
            let back = store
                .get(t)
                .filter(|b| !is_us(Some(b)))
                .map_or(fallback, String::as_str);
            (t.clone(), back.to_owned())
        })
        .collect()
}

/// Whether `handler` (a bundle id from Launch Services) is Termwire.
pub fn is_us(handler: Option<&str>) -> bool {
    handler.is_some_and(|h| h.eq_ignore_ascii_case(BUNDLE_ID))
}

#[cfg(target_os = "macos")]
pub use os::{file_status, set, set_files, status};

#[cfg(target_os = "macos")]
mod os {
    use super::{
        BTreeMap, BUNDLE_ID, FileAssociation, FileAssociationState, OsIntegration,
        OsIntegrationState, SCRIPT_TYPES, TERMINAL_BUNDLE_ID, fallback_handler, file_query_script,
        file_set_script, file_types, group_key, is_us, parse_file_handlers, query_script,
        remember_handlers, restore_plan, set_script,
    };
    use std::path::PathBuf;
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
        check(&codes)
    }

    fn check(codes: &[i64]) -> Result<(), String> {
        match codes.iter().find(|c| **c != 0) {
            Some(code) => Err(format!("Launch Services returned error {code}")),
            None => Ok(()),
        }
    }

    /// The handlers types had before Termwire took them (`file-handlers.json` in the app's
    /// data folder).
    fn store_path() -> Option<PathBuf> {
        dirs::data_dir().map(|d| d.join(BUNDLE_ID).join("file-handlers.json"))
    }

    fn load_store() -> BTreeMap<String, String> {
        store_path()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save_store(store: &BTreeMap<String, String>) -> Result<(), String> {
        let path = store_path().ok_or("no data folder")?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
        std::fs::write(&path, json).map_err(|e| format!("could not write {}: {e}", path.display()))
    }

    fn set_handlers(handlers: &[(String, String)]) -> Result<(), String> {
        if handlers.is_empty() {
            return Ok(());
        }
        let codes: Vec<i64> =
            serde_json::from_str(&jxa(&file_set_script(handlers))?).unwrap_or_default();
        check(&codes)
    }

    /// Groups whose main type opens in Termwire.
    pub fn file_status() -> Vec<FileAssociationState> {
        let handlers = jxa(&file_query_script(&file_types::GROUPS))
            .map(|s| parse_file_handlers(&s))
            .unwrap_or_default();
        file_types::GROUPS
            .iter()
            .map(|g| FileAssociationState {
                id: g.id,
                enabled: handlers
                    .get(group_key(g.id))
                    .and_then(|types| types.first())
                    .is_some_and(|(_, h)| is_us(Some(h))),
                is_default: None,
            })
            .collect()
    }

    pub fn set_files(id: FileAssociation, enabled: bool) -> Result<(), String> {
        let group = file_types::group(id).ok_or("not available on macOS")?;
        let current = parse_file_handlers(&jxa(&file_query_script(std::slice::from_ref(group)))?)
            .remove(group_key(id))
            .unwrap_or_default();
        let mut store = load_store();
        if enabled {
            remember_handlers(&mut store, &current);
            save_store(&store)?;
            let ours: Vec<(String, String)> = current
                .into_iter()
                .map(|(t, _)| (t, BUNDLE_ID.to_owned()))
                .collect();
            set_handlers(&ours)
        } else {
            let plan = restore_plan(&current, &store, fallback_handler(id));
            set_handlers(&plan)?;
            for (t, _) in &current {
                store.remove(t);
            }
            save_store(&store)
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
            s.contains(r#"LSSetDefaultHandlerForURLScheme($('ssh'), $("dev.niessen.termwire"))"#)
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
    fn file_scripts_look_up_types_and_skip_scripts() {
        let q = file_query_script(&file_types::GROUPS);
        assert!(q.contains(r#""markdown": {exts: ["md", "markdown""#));
        assert!(q.contains(r#""images": {exts: ["png""#));
        assert!(q.contains(r#"need: "public.image"}"#));
        assert!(q.contains(r#""text": {exts: ["txt""#));
        assert!(q.contains("UTTypeCreatePreferredIdentifierForTag($('public.filename-extension')"));
        assert!(
            q.contains(r#"var never = ["public.shell-script", "com.apple.terminal.shell-script""#)
        );
        assert!(q.contains(
            r#"var media = ["public.image", "public.audiovisual-content", "com.adobe.pdf"]"#
        ));
        assert!(q.trim_end().ends_with("JSON.stringify(r);"));
        let pdf = file_types::group(FileAssociation::Pdf).expect("pdf");
        let one = file_query_script(std::slice::from_ref(pdf));
        assert!(one.contains(r#""pdf": {exts: ["pdf"], need: "com.adobe.pdf"}"#));
        assert!(!one.contains(r#""text""#));

        let set = file_set_script(&[
            ("net.daringfireball.markdown".into(), BUNDLE_ID.into()),
            ("public.plain-text".into(), "com.apple.TextEdit".into()),
        ]);
        assert_eq!(
            set.matches("LSSetDefaultRoleHandlerForContentType").count(),
            2
        );
        assert!(set.contains(
            r#"$("net.daringfireball.markdown"), 0xFFFFFFFF, $("dev.niessen.termwire")"#
        ));
    }

    #[test]
    fn parses_the_handlers() {
        let h = parse_file_handlers(
            r#"{"text":[["public.plain-text","com.apple.TextEdit"],["dyn.ah62d4rv4ge81e5pe","dev.niessen.termwire"]],"pdf":[]}"#,
        );
        assert_eq!(
            h["text"][0],
            ("public.plain-text".into(), "com.apple.TextEdit".into())
        );
        assert_eq!(h["text"].len(), 2);
        assert!(h["pdf"].is_empty());
        assert!(parse_file_handlers("not json").is_empty());
    }

    #[test]
    fn switching_off_gives_types_back() {
        let pair = |t: &str, h: &str| (t.to_owned(), h.to_owned());
        let mut store = BTreeMap::new();
        remember_handlers(
            &mut store,
            &[
                pair("public.plain-text", "com.microsoft.VSCode"),
                pair("public.json", ""),
                pair("public.yaml", BUNDLE_ID),
            ],
        );
        assert_eq!(
            store,
            BTreeMap::from([("public.plain-text".into(), "com.microsoft.VSCode".into())])
        );
        let plan = restore_plan(
            &[
                pair("public.plain-text", BUNDLE_ID),
                pair("public.json", BUNDLE_ID),
                pair("public.xml", "com.apple.dt.Xcode"),
            ],
            &store,
            fallback_handler(FileAssociation::Text),
        );
        assert_eq!(
            plan,
            [
                pair("public.plain-text", "com.microsoft.VSCode"),
                pair("public.json", "com.apple.TextEdit"),
            ]
        );
        assert_eq!(
            fallback_handler(FileAssociation::Images),
            "com.apple.Preview"
        );
        assert_eq!(
            fallback_handler(FileAssociation::Media),
            "com.apple.QuickTimePlayerX"
        );
    }

    #[test]
    fn group_keys_match_the_ipc_names() {
        for g in &file_types::GROUPS {
            let json = serde_json::to_string(&g.id).expect("json");
            assert_eq!(json, format!("{:?}", group_key(g.id)));
        }
    }

    #[test]
    fn info_plist_declares_the_documents() {
        let plist = include_str!("../../../Info.plist");
        for t in [
            "public.plain-text",
            "net.daringfireball.markdown",
            "public.json",
            "public.png",
            "public.mpeg-4",
            "com.adobe.pdf",
        ] {
            assert!(plist.contains(&format!("<string>{t}</string>")), "{t}");
        }
        // Termwire never takes a type by itself, only when the user makes it the default.
        for rank in ["Owner", "Default"] {
            assert!(
                !plist.contains(&format!("<string>{rank}</string>")),
                "{rank}"
            );
        }
        // Shell scripts stay with the terminal: the Shell document type and the `.command`
        // declaration are the only mentions.
        assert_eq!(
            plist
                .matches("<string>public.shell-script</string>")
                .count(),
            2
        );
    }

    #[test]
    fn recognises_its_bundle_id() {
        assert!(is_us(Some("dev.niessen.termwire")));
        assert!(is_us(Some("Dev.Niessen.Termwire")));
        assert!(!is_us(Some("com.apple.Terminal")));
        assert!(!is_us(None));
    }
}
