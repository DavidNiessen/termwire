// SPDX-License-Identifier: GPL-3.0-or-later
//! Windows: Explorer context menu, `ssh://` links and App Paths, all under
//! `HKEY_CURRENT_USER` and removed again when switched off.
//!
//! Windows' own "Default terminal application" setting is not offered: it only lists packaged
//! (MSIX) apps that declare the `com.microsoft.windows.terminal.host` app extension with an
//! out-of-process COM server implementing `ITerminalHandoff3`, whose marshalling proxy ships
//! inside the Windows Terminal package. Termwire is installed with NSIS / MSI, not MSIX.
// Only tests use the generators on other platforms.
#![cfg_attr(not(windows), allow(dead_code, unused_imports))]

use crate::launch::types::{OsIntegration, OsIntegrationState};

/// Name shown in Default apps and used for our registry keys.
pub const APP_NAME: &str = "Termwire";
/// ProgID `ssh://` links are associated with.
pub const SSH_PROG_ID: &str = "Termwire.ssh";

const CLASSES: &str = r"Software\Classes";
const CAPABILITIES: &str = r"Software\Termwire\Capabilities";
const VENDOR_KEY: &str = r"Software\Termwire";
const REGISTERED_APPS: &str = r"Software\RegisteredApplications";
const APP_PATHS: &str = r"Software\Microsoft\Windows\CurrentVersion\App Paths\termwire.exe";
/// `tw`: the short name, an App Paths entry that points at the same executable.
const ALIAS_APP_PATHS: &str = r"Software\Microsoft\Windows\CurrentVersion\App Paths\tw.exe";
const SSH_USER_CHOICE: &str =
    r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\ssh\UserChoice";

/// Folder, folder background and drive context menus.
const MENU_KEYS: [&str; 3] = [
    r"Software\Classes\Directory\shell\Termwire",
    r"Software\Classes\Directory\Background\shell\Termwire",
    r"Software\Classes\Drive\shell\Termwire",
];

/// A string value under `HKEY_CURRENT_USER` (`name` empty for the key's default value).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegValue {
    pub key: String,
    pub name: &'static str,
    pub data: String,
}

fn value(key: impl Into<String>, name: &'static str, data: impl Into<String>) -> RegValue {
    RegValue {
        key: key.into(),
        name,
        data: data.into(),
    }
}

/// The command line Explorer runs for a folder. `%V\.` keeps the closing quote from being
/// escaped by the trailing backslash of a drive root (`"C:\"`).
pub fn open_folder_command(exe: &str) -> String {
    format!(r#""{exe}" --working-directory "%V\.""#)
}

/// The command line Windows runs for an `ssh://` link. `--ssh-url` makes the app accept
/// exactly one URL and nothing else, so a link with a `"` cannot add options.
pub fn open_url_command(exe: &str) -> String {
    format!(r#""{exe}" {} "%1""#, crate::launch::args::SSH_URL_FLAG)
}

/// What versions before `--ssh-url` registered.
fn legacy_open_url_command(exe: &str) -> String {
    format!(r#""{exe}" "%1""#)
}

/// "Open in Termwire" on folders, folder backgrounds and drives.
pub fn context_menu_values(exe: &str) -> Vec<RegValue> {
    MENU_KEYS
        .iter()
        .flat_map(|key| {
            [
                value(*key, "", "Open in Termwire"),
                value(*key, "Icon", format!("\"{exe}\",0")),
                value(format!(r"{key}\command"), "", open_folder_command(exe)),
            ]
        })
        .collect()
}

/// The `Termwire.ssh` ProgID and the capabilities that list Termwire in Settings → Apps →
/// Default apps. `scheme_key` also registers the `ssh` scheme itself, for when no other app has.
pub fn ssh_values(exe: &str, scheme_key: bool) -> Vec<RegValue> {
    let prog = format!(r"{CLASSES}\{SSH_PROG_ID}");
    let mut v = vec![
        value(&prog, "", "SSH link (Termwire)"),
        value(&prog, "URL Protocol", ""),
        value(format!(r"{prog}\DefaultIcon"), "", format!("\"{exe}\",0")),
        value(
            format!(r"{prog}\shell\open\command"),
            "",
            open_url_command(exe),
        ),
        value(CAPABILITIES, "ApplicationName", APP_NAME),
        value(
            CAPABILITIES,
            "ApplicationDescription",
            "Secure, serverless SSH client",
        ),
        value(
            format!(r"{CAPABILITIES}\URLAssociations"),
            "ssh",
            SSH_PROG_ID,
        ),
        value(REGISTERED_APPS, APP_NAME, CAPABILITIES),
    ];
    if scheme_key {
        let scheme = format!(r"{CLASSES}\ssh");
        v.extend([
            value(&scheme, "", "URL:SSH Protocol"),
            value(&scheme, "URL Protocol", ""),
            value(format!(r"{scheme}\DefaultIcon"), "", format!("\"{exe}\",0")),
            value(
                format!(r"{scheme}\shell\open\command"),
                "",
                open_url_command(exe),
            ),
        ]);
    }
    v
}

/// `termwire` in Run (Win+R), Explorer's address bar and `start termwire`.
pub fn app_paths_values(exe: &str) -> Vec<RegValue> {
    let dir = exe.rsplit_once('\\').map_or("", |(d, _)| d);
    vec![value(APP_PATHS, "", exe), value(APP_PATHS, "Path", dir)]
}

/// The same for `tw`. Written only while no other program uses the name.
pub fn alias_values(exe: &str) -> Vec<RegValue> {
    let dir = exe.rsplit_once('\\').map_or("", |(d, _)| d);
    vec![
        value(ALIAS_APP_PATHS, "", exe),
        value(ALIAS_APP_PATHS, "Path", dir),
    ]
}

/// Whether the `tw` entry may be written or removed: it is missing or points at `exe`.
pub fn alias_is_ours_or_free(registered: Option<&str>, exe: &str) -> bool {
    registered.is_none_or(|r| r.trim_matches('"').eq_ignore_ascii_case(exe))
}

/// Keys removed when an integration is switched off (the `ssh` scheme key separately, and
/// only if it still points at Termwire).
pub fn owned_keys(id: OsIntegration) -> Vec<String> {
    match id {
        OsIntegration::ContextMenu => MENU_KEYS.iter().map(|k| (*k).to_owned()).collect(),
        OsIntegration::SshLinks => vec![format!(r"{CLASSES}\{SSH_PROG_ID}"), CAPABILITIES.into()],
        OsIntegration::AppPaths => vec![APP_PATHS.into()],
        OsIntegration::DefaultTerminal | OsIntegration::ScriptFiles => Vec::new(),
    }
}

/// Whether a command registered for a key launches the executable `exe`.
pub fn is_our_command(command: &str, exe: &str) -> bool {
    command
        .trim_start()
        .strip_prefix('"')
        .and_then(|c| c.split_once('"'))
        .is_some_and(|(path, _)| path.eq_ignore_ascii_case(exe))
}

/// Integrations Windows supports, in display order.
pub const SUPPORTED: [OsIntegration; 3] = [
    OsIntegration::ContextMenu,
    OsIntegration::SshLinks,
    OsIntegration::AppPaths,
];

#[cfg(windows)]
pub use os::{set, status, upgrade};

#[cfg(windows)]
mod os {
    use super::{
        ALIAS_APP_PATHS, APP_NAME, CLASSES, OsIntegration, OsIntegrationState, REGISTERED_APPS,
        RegValue, SSH_PROG_ID, SSH_USER_CHOICE, SUPPORTED, VENDOR_KEY, alias_is_ours_or_free,
        alias_values, app_paths_values, context_menu_values, is_our_command,
        legacy_open_url_command, owned_keys, ssh_values,
    };
    use windows_registry::CURRENT_USER;

    fn exe() -> Result<String, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        Ok(exe.to_string_lossy().into_owned())
    }

    fn get(key: &str, name: &str) -> Option<String> {
        CURRENT_USER.open(key).ok()?.get_string(name).ok()
    }

    fn all_present(values: &[RegValue]) -> bool {
        values
            .iter()
            .all(|v| get(&v.key, v.name).as_deref() == Some(v.data.as_str()))
    }

    fn write(values: &[RegValue]) -> Result<(), String> {
        for v in values {
            CURRENT_USER
                .create(&v.key)
                .and_then(|k| k.set_string(v.name, &v.data))
                .map_err(|e| format!(r"could not write HKCU\{}: {e}", v.key))?;
        }
        Ok(())
    }

    fn remove_tree(key: &str) -> Result<(), String> {
        if CURRENT_USER.open(key).is_err() {
            return Ok(());
        }
        CURRENT_USER
            .remove_tree(key)
            .map_err(|e| format!(r"could not remove HKCU\{key}: {e}"))
    }

    /// The `ssh` scheme key's command, if the key exists.
    fn scheme_command() -> Option<String> {
        get(&format!(r"{CLASSES}\ssh\shell\open\command"), "")
    }

    /// Whether `tw` may point at Termwire: nothing else registered it.
    fn alias_free(exe: &str) -> bool {
        alias_is_ours_or_free(get(ALIAS_APP_PATHS, "").as_deref(), exe)
    }

    /// Rewrites `ssh://` registrations of older versions (`"%1"` without `--ssh-url`), and adds
    /// `tw` where older versions only registered `termwire`.
    pub fn upgrade() {
        let Ok(exe) = exe() else {
            return;
        };
        if all_present(&app_paths_values(&exe))
            && alias_free(&exe)
            && let Err(e) = write(&alias_values(&exe))
        {
            log::warn!("could not register tw: {e}");
        }
        let legacy = legacy_open_url_command(&exe);
        let is_legacy = |c: Option<String>| c.is_some_and(|c| c.eq_ignore_ascii_case(&legacy));
        let scheme = scheme_command();
        let scheme_legacy = is_legacy(scheme.clone());
        let prog = get(&format!(r"{CLASSES}\{SSH_PROG_ID}\shell\open\command"), "");
        if !scheme_legacy && !is_legacy(prog) {
            return;
        }
        let scheme_ours = scheme.is_some_and(|c| is_our_command(&c, &exe));
        if let Err(e) = write(&ssh_values(&exe, scheme_ours)) {
            log::warn!("could not update the ssh:// registration: {e}");
        }
    }

    pub fn status() -> Vec<OsIntegrationState> {
        let Ok(exe) = exe() else {
            return Vec::new();
        };
        SUPPORTED
            .iter()
            .map(|&id| {
                let (enabled, is_default) = match id {
                    OsIntegration::ContextMenu => (all_present(&context_menu_values(&exe)), None),
                    OsIntegration::AppPaths => (all_present(&app_paths_values(&exe)), None),
                    _ => {
                        let enabled = all_present(&ssh_values(&exe, false));
                        // A choice made in Default apps wins over the scheme's own command.
                        let default = match get(SSH_USER_CHOICE, "ProgId") {
                            Some(prog) => prog.eq_ignore_ascii_case(SSH_PROG_ID),
                            None => scheme_command().is_some_and(|c| is_our_command(&c, &exe)),
                        };
                        (enabled, enabled.then_some(default))
                    }
                };
                OsIntegrationState {
                    id,
                    enabled,
                    is_default,
                }
            })
            .collect()
    }

    pub fn set(id: OsIntegration, enabled: bool) -> Result<(), String> {
        let exe = exe()?;
        match (id, enabled) {
            (OsIntegration::ContextMenu, true) => write(&context_menu_values(&exe)),
            (OsIntegration::AppPaths, true) => {
                write(&app_paths_values(&exe))?;
                if alias_free(&exe) {
                    write(&alias_values(&exe))?;
                }
                Ok(())
            }
            (OsIntegration::SshLinks, true) => {
                // Take over the scheme only if no other app registered it.
                let free = scheme_command().is_none_or(|c| is_our_command(&c, &exe));
                write(&ssh_values(&exe, free))
            }
            (OsIntegration::SshLinks, false) => {
                for key in owned_keys(id) {
                    remove_tree(&key)?;
                }
                if let Ok(k) = CURRENT_USER.open(REGISTERED_APPS) {
                    let _ = k.remove_value(APP_NAME);
                }
                // `Software\Termwire` only held the capabilities.
                if CURRENT_USER
                    .open(VENDOR_KEY)
                    .is_ok_and(|k| k.keys().is_ok_and(|mut i| i.next().is_none()))
                {
                    remove_tree(VENDOR_KEY)?;
                }
                if scheme_command().is_some_and(|c| is_our_command(&c, &exe)) {
                    remove_tree(&format!(r"{CLASSES}\ssh"))?;
                }
                Ok(())
            }
            (OsIntegration::ContextMenu | OsIntegration::AppPaths, false) => {
                for key in owned_keys(id) {
                    remove_tree(&key)?;
                }
                if id == OsIntegration::AppPaths
                    && get(ALIAS_APP_PATHS, "").is_some()
                    && alias_free(&exe)
                {
                    remove_tree(ALIAS_APP_PATHS)?;
                }
                Ok(())
            }
            (OsIntegration::DefaultTerminal | OsIntegration::ScriptFiles, _) => {
                Err("not available on Windows".into())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = r"C:\Users\me\AppData\Local\Termwire\termwire.exe";

    #[test]
    fn context_menu_opens_the_folder() {
        let v = context_menu_values(EXE);
        assert_eq!(v.len(), 9);
        assert!(v.contains(&value(
            r"Software\Classes\Directory\Background\shell\Termwire\command",
            "",
            r#""C:\Users\me\AppData\Local\Termwire\termwire.exe" --working-directory "%V\.""#,
        )));
        assert!(v.iter().all(|r| r.key.starts_with(r"Software\Classes\")));
        // Everything written is removed again.
        let owned = owned_keys(OsIntegration::ContextMenu);
        assert!(
            v.iter()
                .all(|r| owned.iter().any(|k| r.key.starts_with(k.as_str())))
        );
    }

    #[test]
    fn ssh_links_register_a_prog_id_and_capabilities() {
        let v = ssh_values(EXE, false);
        assert!(v.contains(&value(
            r"Software\Classes\Termwire.ssh\shell\open\command",
            "",
            r#""C:\Users\me\AppData\Local\Termwire\termwire.exe" --ssh-url "%1""#,
        )));
        assert!(v.contains(&value(
            r"Software\Termwire\Capabilities\URLAssociations",
            "ssh",
            "Termwire.ssh"
        )));
        assert!(v.contains(&value(
            r"Software\RegisteredApplications",
            "Termwire",
            r"Software\Termwire\Capabilities"
        )));
        assert!(!v.iter().any(|r| r.key == r"Software\Classes\ssh"));
        let with_scheme = ssh_values(EXE, true);
        assert!(with_scheme.contains(&value(r"Software\Classes\ssh", "URL Protocol", "")));
        assert_eq!(with_scheme.len(), v.len() + 4);
    }

    #[test]
    fn app_paths_point_at_the_executable() {
        assert_eq!(
            app_paths_values(EXE),
            [
                value(APP_PATHS, "", EXE),
                value(APP_PATHS, "Path", r"C:\Users\me\AppData\Local\Termwire"),
            ]
        );
        assert_eq!(owned_keys(OsIntegration::AppPaths), [APP_PATHS]);
    }

    #[test]
    fn tw_points_at_the_same_executable_unless_taken() {
        assert_eq!(
            alias_values(EXE),
            [
                value(ALIAS_APP_PATHS, "", EXE),
                value(
                    ALIAS_APP_PATHS,
                    "Path",
                    r"C:\Users\me\AppData\Local\Termwire"
                ),
            ]
        );
        assert!(ALIAS_APP_PATHS.ends_with(r"\App Paths\tw.exe"));
        assert!(alias_is_ours_or_free(None, EXE));
        assert!(alias_is_ours_or_free(Some(EXE), EXE));
        assert!(alias_is_ours_or_free(
            Some(&format!("\"{}\"", EXE.to_uppercase())),
            EXE
        ));
        assert!(!alias_is_ours_or_free(Some(r"C:\Tools\tw.exe"), EXE));
    }

    #[test]
    fn recognises_its_own_commands() {
        assert!(is_our_command(&open_url_command(EXE), EXE));
        assert!(is_our_command(&open_url_command(&EXE.to_uppercase()), EXE));
        // Registrations of older versions are still ours (and are upgraded on start).
        assert!(is_our_command(&legacy_open_url_command(EXE), EXE));
        assert!(!is_our_command(r#""C:\PuTTY\putty.exe" "%1""#, EXE));
        assert!(!is_our_command(
            r"C:\Users\me\AppData\Local\Termwire\termwire.exe %1",
            EXE
        ));
        assert!(!is_our_command("", EXE));
    }
}
