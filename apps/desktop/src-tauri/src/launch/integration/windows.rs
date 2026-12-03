// SPDX-License-Identifier: GPL-3.0-or-later
//! Windows: Explorer context menu, `ssh://` links, App Paths and the file types the editor
//! opens, all under `HKEY_CURRENT_USER` and removed again when switched off.
//!
//! Windows does not let programs choose the default app for a file type: the choice
//! (`FileExts\.<ext>\UserChoice`) is protected by a hash only the Settings app and Explorer
//! write. Termwire registers itself as a candidate (a ProgID per group of types,
//! `OpenWithProgids`, `Applications\termwire.exe` and its capabilities) and the user picks it
//! in "Open with" or in Settings → Apps → Default apps.
//!
//! Windows' own "Default terminal application" setting is not offered: it only lists packaged
//! (MSIX) apps that declare the `com.microsoft.windows.terminal.host` app extension with an
//! out-of-process COM server implementing `ITerminalHandoff3`, whose marshalling proxy ships
//! inside the Windows Terminal package. Termwire is installed with NSIS / MSI, not MSIX.
// Only tests use the generators on other platforms.
#![cfg_attr(not(windows), allow(dead_code, unused_imports))]

use super::file_types::{self, FileGroup};
use crate::launch::types::{
    FileAssociation, FileAssociationState, OsIntegration, OsIntegrationState,
};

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
const APP_DESCRIPTION: &str = "Secure, serverless SSH client";
/// Where Explorer keeps the user's choice per extension (`UserChoice`, on newer builds also
/// `UserChoiceLatest`).
const FILE_EXTS: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts";
/// "Open with Termwire" on every file.
const ALL_FILES_MENU: &str = r"Software\Classes\*\shell\Termwire";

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
    pub name: String,
    pub data: String,
}

fn value(key: impl Into<String>, name: impl Into<String>, data: impl Into<String>) -> RegValue {
    RegValue {
        key: key.into(),
        name: name.into(),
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
        value(CAPABILITIES, "ApplicationDescription", APP_DESCRIPTION),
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
        // The capabilities themselves go once no file type uses them either.
        OsIntegration::SshLinks => vec![
            format!(r"{CLASSES}\{SSH_PROG_ID}"),
            format!(r"{CAPABILITIES}\URLAssociations"),
        ],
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

/// The command line Windows runs to open a file in the editor.
pub fn open_file_command(exe: &str) -> String {
    format!(r#""{exe}" open "%1""#)
}

/// `Software\Classes\Applications\termwire.exe`: how Windows starts Termwire from "Open with",
/// and which types it lists it for (`SupportedTypes`).
pub fn application_key(exe: &str) -> String {
    let name = exe.rsplit_once('\\').map_or(exe, |(_, n)| n);
    format!(r"{CLASSES}\Applications\{name}")
}

/// What every file group needs: `Applications\termwire.exe` and Termwire's capabilities,
/// which list it in Settings → Apps → Default apps.
pub fn file_shared_values(exe: &str) -> Vec<RegValue> {
    let app = application_key(exe);
    vec![
        value(&app, "FriendlyAppName", APP_NAME),
        value(format!(r"{app}\DefaultIcon"), "", format!("\"{exe}\",0")),
        value(
            format!(r"{app}\shell\open\command"),
            "",
            open_file_command(exe),
        ),
        value(CAPABILITIES, "ApplicationName", APP_NAME),
        value(CAPABILITIES, "ApplicationDescription", APP_DESCRIPTION),
        value(REGISTERED_APPS, APP_NAME, CAPABILITIES),
    ]
}

/// A group's ProgID and the entries that offer it for each of the group's extensions: "Open
/// with" (`OpenWithProgids`, `SupportedTypes`) and Default apps (`FileAssociations`).
pub fn file_group_values(group: &FileGroup, exe: &str) -> Vec<RegValue> {
    let prog = format!(r"{CLASSES}\{}", group.prog_id);
    let app = application_key(exe);
    let mut v = vec![
        value(&prog, "", group.type_name),
        value(format!(r"{prog}\DefaultIcon"), "", format!("\"{exe}\",0")),
        value(
            format!(r"{prog}\shell\open\command"),
            "",
            open_file_command(exe),
        ),
    ];
    for ext in group.extensions {
        v.extend([
            value(
                format!(r"{CLASSES}\.{ext}\OpenWithProgids"),
                group.prog_id,
                "",
            ),
            value(format!(r"{app}\SupportedTypes"), format!(".{ext}"), ""),
            value(
                format!(r"{CAPABILITIES}\FileAssociations"),
                format!(".{ext}"),
                group.prog_id,
            ),
        ]);
    }
    v
}

/// "Open with Termwire" in the context menu of every file.
pub fn open_with_menu_values(exe: &str) -> Vec<RegValue> {
    vec![
        value(ALL_FILES_MENU, "", "Open with Termwire"),
        value(ALL_FILES_MENU, "Icon", format!("\"{exe}\",0")),
        value(
            format!(r"{ALL_FILES_MENU}\command"),
            "",
            open_file_command(exe),
        ),
    ]
}

/// The user's choice for `.ext` in Explorer (`UserChoiceLatest` on newer builds wins).
pub fn user_choice_keys(ext: &str) -> [String; 2] {
    [
        format!(r"{FILE_EXTS}\.{ext}\UserChoiceLatest"),
        format!(r"{FILE_EXTS}\.{ext}\UserChoice"),
    ]
}

/// Whether a `UserChoice` ProgId opens Termwire: the group's ProgID, or Termwire picked by
/// path in "Open with" (`Applications\termwire.exe`).
pub fn is_our_choice(prog_id: &str, group: &FileGroup, exe: &str) -> bool {
    let app = application_key(exe);
    let app = app.strip_prefix(r"Software\Classes\").unwrap_or(&app);
    prog_id.eq_ignore_ascii_case(group.prog_id) || prog_id.eq_ignore_ascii_case(app)
}

/// Keys Termwire may delete once removing its values left them empty (no values, no
/// subkeys): the `.ext` keys it created for `OpenWithProgids`, and its own keys.
pub fn prunable(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.starts_with(r"software\classes\.")
        || k.starts_with(r"software\classes\applications\")
        || k.starts_with(r"software\termwire\")
        || k == r"software\termwire"
}

/// Integrations Windows supports, in display order.
pub const SUPPORTED: [OsIntegration; 3] = [
    OsIntegration::ContextMenu,
    OsIntegration::SshLinks,
    OsIntegration::AppPaths,
];

/// File associations Windows supports, in display order.
pub const FILE_SUPPORTED: [FileAssociation; 7] = [
    FileAssociation::Text,
    FileAssociation::Markdown,
    FileAssociation::Data,
    FileAssociation::Images,
    FileAssociation::Media,
    FileAssociation::Pdf,
    FileAssociation::OpenWithMenu,
];

#[cfg(windows)]
pub use os::{file_status, set, set_files, status, upgrade};

#[cfg(windows)]
mod os {
    use super::{
        ALIAS_APP_PATHS, ALL_FILES_MENU, APP_NAME, CAPABILITIES, CLASSES, FILE_SUPPORTED,
        FileAssociation, FileAssociationState, OsIntegration, OsIntegrationState, REGISTERED_APPS,
        RegValue, SSH_PROG_ID, SSH_USER_CHOICE, SUPPORTED, VENDOR_KEY, alias_is_ours_or_free,
        alias_values, app_paths_values, application_key, context_menu_values, file_group_values,
        file_shared_values, file_types, is_our_choice, is_our_command, legacy_open_url_command,
        open_with_menu_values, owned_keys, prunable, ssh_values, user_choice_keys,
    };
    use windows_registry::{CURRENT_USER, Key};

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
            .all(|v| get(&v.key, &v.name).as_deref() == Some(v.data.as_str()))
    }

    fn write(values: &[RegValue]) -> Result<(), String> {
        for v in values {
            CURRENT_USER
                .create(&v.key)
                .and_then(|k| k.set_string(&v.name, &v.data))
                .map_err(|e| format!(r"could not write HKCU\{}: {e}", v.key))?;
        }
        Ok(())
    }

    /// An existing key, opened for writing (`open` only reads).
    fn open_writable(key: &str) -> Option<Key> {
        CURRENT_USER.options().read().write().open(key).ok()
    }

    fn is_empty(key: &str) -> bool {
        CURRENT_USER.open(key).is_ok_and(|k| {
            k.keys().is_ok_and(|mut i| i.next().is_none())
                && k.values().is_ok_and(|mut i| i.next().is_none())
        })
    }

    /// Removes `values`, then the keys of Termwire's that this left empty.
    fn remove_values(values: &[RegValue]) -> Result<(), String> {
        for v in values {
            if let Some(k) = open_writable(&v.key)
                && k.get_string(&v.name).is_ok()
            {
                k.remove_value(&v.name)
                    .map_err(|e| format!(r"could not remove HKCU\{}\{}: {e}", v.key, v.name))?;
            }
            let mut key = v.key.as_str();
            while prunable(key) && is_empty(key) {
                remove_tree(key)?;
                match key.rsplit_once('\\') {
                    Some((parent, _)) => key = parent,
                    None => break,
                }
            }
        }
        Ok(())
    }

    /// Tells Explorer that associations changed, so "Open with" and icons update.
    #[allow(unsafe_code)]
    fn notify_shell() {
        use windows::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
        // SAFETY: SHCNE_ASSOCCHANGED takes no items.
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    }

    /// Removes Termwire's capabilities (and its Default apps entry) once neither `ssh://` nor
    /// any file type uses them.
    fn drop_capabilities_if_unused() -> Result<(), String> {
        let unused = |sub: &str| {
            let key = format!(r"{CAPABILITIES}\{sub}");
            CURRENT_USER.open(&key).is_err() || is_empty(&key)
        };
        if !unused("URLAssociations") || !unused("FileAssociations") {
            return Ok(());
        }
        remove_tree(CAPABILITIES)?;
        if let Some(k) = open_writable(REGISTERED_APPS) {
            let _ = k.remove_value(APP_NAME);
        }
        // `Software\Termwire` only held the capabilities.
        if is_empty(VENDOR_KEY) {
            remove_tree(VENDOR_KEY)?;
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
                drop_capabilities_if_unused()?;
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

    /// Whether `group` is registered (its ProgID and the shared entries are in place).
    fn group_enabled(group: &file_types::FileGroup, exe: &str) -> bool {
        all_present(&file_shared_values(exe)) && all_present(&file_group_values(group, exe))
    }

    pub fn file_status() -> Vec<FileAssociationState> {
        let Ok(exe) = exe() else {
            return Vec::new();
        };
        FILE_SUPPORTED
            .iter()
            .map(|&id| {
                let Some(group) = file_types::group(id) else {
                    return FileAssociationState {
                        id,
                        enabled: all_present(&open_with_menu_values(&exe)),
                        is_default: None,
                    };
                };
                let enabled = group_enabled(group, &exe);
                // Only the user's choice in Explorer or Settings makes Termwire the default.
                let main = group.extensions[0];
                let is_default = user_choice_keys(main)
                    .iter()
                    .find_map(|k| get(k, "ProgId"))
                    .is_some_and(|p| is_our_choice(&p, group, &exe));
                FileAssociationState {
                    id,
                    enabled,
                    is_default: enabled.then_some(is_default),
                }
            })
            .collect()
    }

    pub fn set_files(id: FileAssociation, enabled: bool) -> Result<(), String> {
        let exe = exe()?;
        let result = set_files_for(id, enabled, &exe);
        notify_shell();
        result
    }

    fn set_files_for(id: FileAssociation, enabled: bool, exe: &str) -> Result<(), String> {
        let Some(group) = file_types::group(id) else {
            return if enabled {
                write(&open_with_menu_values(exe))
            } else {
                remove_tree(ALL_FILES_MENU)
            };
        };
        if enabled {
            write(&file_shared_values(exe))?;
            return write(&file_group_values(group, exe));
        }
        // The ProgID goes as a whole; a choice in Explorer that still names it falls back to
        // the type's previous app.
        let prog = format!(r"{CLASSES}\{}", group.prog_id);
        remove_tree(&prog)?;
        let entries: Vec<RegValue> = file_group_values(group, exe)
            .into_iter()
            .filter(|v| !v.key.starts_with(&prog))
            .collect();
        remove_values(&entries)?;
        if !file_types::GROUPS
            .iter()
            .any(|g| g.id != id && group_enabled(g, exe))
        {
            remove_tree(&application_key(exe))?;
            drop_capabilities_if_unused()?;
        }
        Ok(())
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

    fn markdown() -> &'static FileGroup {
        file_types::group(FileAssociation::Markdown).expect("markdown group")
    }

    #[test]
    fn file_groups_register_a_prog_id_and_open_with_entries() {
        let v = file_group_values(markdown(), EXE);
        assert!(v.contains(&value(
            r"Software\Classes\Termwire.Markdown\shell\open\command",
            "",
            r#""C:\Users\me\AppData\Local\Termwire\termwire.exe" open "%1""#,
        )));
        assert!(v.contains(&value(
            r"Software\Classes\.md\OpenWithProgids",
            "Termwire.Markdown",
            ""
        )));
        assert!(v.contains(&value(
            r"Software\Classes\Applications\termwire.exe\SupportedTypes",
            ".md",
            ""
        )));
        assert!(v.contains(&value(
            r"Software\Termwire\Capabilities\FileAssociations",
            ".markdown",
            "Termwire.Markdown"
        )));
        assert_eq!(v.len(), 3 + 3 * markdown().extensions.len());
        // Nothing is written as the extension's own default: Windows keeps the user's choice.
        assert!(
            !v.iter()
                .any(|r| r.key == r"Software\Classes\.md" && r.name.is_empty())
        );
        assert!(v.iter().all(|r| r.key.starts_with(r"Software\")));

        let shared = file_shared_values(EXE);
        assert!(shared.contains(&value(
            r"Software\Classes\Applications\termwire.exe\shell\open\command",
            "",
            open_file_command(EXE)
        )));
        // The same capabilities as for ssh:// links, so both can be on at once.
        let ssh = ssh_values(EXE, false);
        for name in ["ApplicationName", "ApplicationDescription"] {
            let a = shared.iter().find(|r| r.name == name);
            assert!(a.is_some() && ssh.contains(a.expect("value")), "{name}");
        }
        assert!(shared.contains(&value(REGISTERED_APPS, APP_NAME, CAPABILITIES)));
    }

    #[test]
    fn open_with_menu_is_on_every_file() {
        let v = open_with_menu_values(EXE);
        assert_eq!(
            v,
            [
                value(
                    r"Software\Classes\*\shell\Termwire",
                    "",
                    "Open with Termwire"
                ),
                value(
                    r"Software\Classes\*\shell\Termwire",
                    "Icon",
                    format!("\"{EXE}\",0")
                ),
                value(
                    r"Software\Classes\*\shell\Termwire\command",
                    "",
                    open_file_command(EXE)
                ),
            ]
        );
    }

    #[test]
    fn recognises_its_choice_in_explorer() {
        let g = markdown();
        assert_eq!(
            user_choice_keys("md")[1],
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice"
        );
        assert!(is_our_choice("Termwire.Markdown", g, EXE));
        assert!(is_our_choice("termwire.markdown", g, EXE));
        assert!(is_our_choice(r"Applications\termwire.exe", g, EXE));
        assert!(!is_our_choice("Termwire.Text", g, EXE));
        assert!(!is_our_choice("VSCode.md", g, EXE));
        assert!(!is_our_choice(r"Applications\notepad.exe", g, EXE));
    }

    #[test]
    fn only_prunes_its_own_keys() {
        for key in [
            r"Software\Classes\.md\OpenWithProgids",
            r"Software\Classes\.md",
            r"Software\Classes\Applications\termwire.exe\SupportedTypes",
            r"Software\Termwire\Capabilities\FileAssociations",
            r"Software\Termwire",
        ] {
            assert!(prunable(key), "{key}");
        }
        for key in [
            r"Software\Classes",
            r"Software\Classes\Applications",
            r"Software\Classes\txtfile",
            r"Software\RegisteredApplications",
            r"Software",
        ] {
            assert!(!prunable(key), "{key}");
        }
        // Every value of a group is removed by the ProgID tree or by value, under keys that
        // may be pruned.
        let prog = format!(r"Software\Classes\{}", markdown().prog_id);
        assert!(
            file_group_values(markdown(), EXE)
                .iter()
                .all(|v| v.key.starts_with(&prog) || prunable(&v.key))
        );
    }

    #[test]
    fn uninstaller_removes_the_file_associations() {
        let nsh = include_str!("../../../windows/installer-hooks.nsh");
        for g in &file_types::GROUPS {
            assert!(
                nsh.contains(&format!(
                    r#"DeleteRegKey HKCU "Software\Classes\{}""#,
                    g.prog_id
                )),
                "{}",
                g.prog_id
            );
            for ext in g.extensions {
                let line = format!(
                    r#"DeleteRegValue HKCU "Software\Classes\.{ext}\OpenWithProgids" "{}""#,
                    g.prog_id
                );
                assert!(nsh.contains(&line), "missing: {line}");
            }
        }
        for key in [
            r"Software\Classes\Applications\termwire.exe",
            r"Software\Classes\*\shell\Termwire",
        ] {
            assert!(
                nsh.contains(&format!(r#"DeleteRegKey HKCU "{key}""#)),
                "{key}"
            );
        }
    }
}
