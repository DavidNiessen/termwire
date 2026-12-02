// SPDX-License-Identifier: GPL-3.0-or-later
//! Linux: the default terminal of `xdg-terminal-exec` (`~/.config/xdg-terminals.list`) and
//! the `x-scheme-handler/ssh` default (`xdg-mime`, `~/.config/mimeapps.list`).
//!
//! The packages ship `Termwire.desktop` (see `linux/termwire.desktop` in the app crate)
//! with `Categories=System;TerminalEmulator;` and the `X-TerminalArg*` keys. Without an
//! installed entry (AppImage, a source build) one is written to `~/.local/share/applications`.
//! `update-alternatives --config x-terminal-emulator` needs root and is left to the user.
// Only tests use the generators on other platforms.
#![cfg_attr(not(target_os = "linux"), allow(dead_code, unused_imports))]

use super::file_types;
use crate::launch::types::{
    FileAssociation, FileAssociationState, OsIntegration, OsIntegrationState,
};

/// Desktop entry id of the packages (Tauri names it after the product name).
pub const DESKTOP_ID: &str = "Termwire.desktop";
/// Marks a desktop entry Termwire wrote itself (and may delete again).
pub const GENERATED_KEY: &str = "X-Termwire-Generated";
pub const SSH_MIME: &str = "x-scheme-handler/ssh";

/// Quotes one argument of an `Exec` line (Desktop Entry Specification, "The Exec key"), then
/// escapes it as a desktop entry string value.
pub fn exec_arg(arg: &str) -> String {
    const RESERVED: &[char] = &[
        ' ', '\t', '\n', '"', '\'', '\\', '>', '<', '~', '|', '&', ';', '$', '*', '?', '#', '(',
        ')', '`', '=', '%',
    ];
    let quoted = if arg.is_empty() || arg.contains(RESERVED) {
        let mut q = String::from("\"");
        for c in arg.chars() {
            if matches!(c, '"' | '`' | '$' | '\\') {
                q.push('\\');
            }
            q.push(c);
        }
        q.push('"');
        q
    } else {
        arg.to_owned()
    };
    // String values escape backslashes once more; `%` is a field code.
    quoted.replace('\\', "\\\\").replace('%', "%%")
}

/// A desktop entry that registers `exec` as a terminal emulator and `ssh://` handler.
pub fn desktop_entry(exec: &str, icon: &str) -> String {
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Termwire\n\
         GenericName=Terminal\n\
         Comment=Secure, serverless SSH client and terminal\n\
         Exec={} %U\n\
         Icon={icon}\n\
         Terminal=false\n\
         Categories=System;TerminalEmulator;\n\
         Keywords=ssh;sftp;mosh;telnet;shell;terminal;console;\n\
         MimeType=x-scheme-handler/ssh;\n\
         StartupWMClass=termwire\n\
         X-TerminalArgExec=-e\n\
         X-TerminalArgDir=--working-directory=\n\
         X-TerminalArgTitle=--title=\n\
         {GENERATED_KEY}=true\n",
        exec_arg(exec),
    )
}

/// The desktop id of an `xdg-terminals.list` line (`+id:action` → `id`), if it has one.
fn list_entry(line: &str) -> Option<&str> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let line = line.trim_start_matches(['+', '-']);
    Some(line.split(':').next().unwrap_or(line).trim())
}

/// The preferred terminal of an `xdg-terminals.list`.
pub fn first_terminal(list: &str) -> Option<&str> {
    list.lines().find_map(list_entry)
}

/// `list` without `id`.
pub fn terminals_without(list: &str, id: &str) -> String {
    let mut out: String = list
        .lines()
        .filter(|l| list_entry(l) != Some(id))
        .flat_map(|l| [l, "\n"])
        .collect();
    if out.trim().is_empty() {
        out.clear();
    }
    out
}

/// `list` with `id` as the first choice (other entries keep their order).
pub fn terminals_with(list: &str, id: &str) -> String {
    format!("{id}\n{}", terminals_without(list, id))
}

/// The `[Default Applications]` handler of `mime` in a `mimeapps.list`.
pub fn mime_default(list: &str, mime: &str) -> Option<String> {
    let mut in_defaults = false;
    for line in list.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_defaults = line == "[Default Applications]";
        } else if in_defaults
            && let Some((k, v)) = line.split_once('=')
            && k.trim() == mime
        {
            return v
                .split(';')
                .map(str::trim)
                .find(|s| !s.is_empty())
                .map(Into::into);
        }
    }
    None
}

/// `list` without its `[Default Applications]` line for `mime`, and the handlers that line
/// named, minus `id`.
fn take_default_line(list: &str, mime: &str, id: &str) -> (String, Vec<String>) {
    let mut in_defaults = false;
    let mut out = String::new();
    let mut handlers = Vec::new();
    for line in list.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_defaults = trimmed == "[Default Applications]";
        } else if in_defaults
            && let Some((k, v)) = trimmed.split_once('=')
            && k.trim() == mime
        {
            handlers.extend(
                v.split(';')
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != id)
                    .map(str::to_owned),
            );
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    (out, handlers)
}

/// Puts the `[Default Applications]` line `mime=handlers` into `list` (which has none).
fn put_default_line(list: &str, mime: &str, handlers: &[String]) -> String {
    let entry = format!("{mime}={};\n", handlers.join(";"));
    let mut out = String::new();
    let mut done = false;
    for line in list.lines() {
        out.push_str(line);
        out.push('\n');
        if !done && line.trim() == "[Default Applications]" {
            out.push_str(&entry);
            done = true;
        }
    }
    if !done {
        if !out.is_empty() && !out.ends_with("\n\n") {
            out.push('\n');
        }
        out.push_str("[Default Applications]\n");
        out.push_str(&entry);
    }
    out
}

/// `list` with `id` removed as the default for `mime` (other handlers are kept).
pub fn mime_without(list: &str, mime: &str, id: &str) -> String {
    let (rest, handlers) = take_default_line(list, mime, id);
    if handlers.is_empty() {
        rest
    } else {
        put_default_line(&rest, mime, &handlers)
    }
}

/// `list` with `id` as the default for `mime`, ahead of the handlers it already named.
pub fn mime_with(list: &str, mime: &str, id: &str) -> String {
    let (rest, others) = take_default_line(list, mime, id);
    let handlers: Vec<String> = std::iter::once(id.to_owned()).chain(others).collect();
    put_default_line(&rest, mime, &handlers)
}

/// Desktop entry id of the editor (opens files; shipped next to `Termwire.desktop`).
pub const EDITOR_DESKTOP_ID: &str = "Termwire-Editor.desktop";

/// A desktop entry that opens files in Termwire's editor: `exec open <files>`. Hidden from
/// menus (`Termwire.desktop` is the launcher); it still shows in "Open with" lists.
pub fn editor_desktop_entry(exec: &str, icon: &str) -> String {
    let mimes: String = file_types::all_mime_types()
        .flat_map(|m| [m, ";"])
        .collect();
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Termwire Editor\n\
         GenericName=Text Editor\n\
         Comment=Edit and view files in Termwire\n\
         Exec={} open %F\n\
         Icon={icon}\n\
         Terminal=false\n\
         NoDisplay=true\n\
         Categories=Utility;TextEditor;Development;\n\
         MimeType={mimes}\n\
         StartupWMClass=termwire\n\
         {GENERATED_KEY}=true\n",
        exec_arg(exec),
    )
}

/// `list` with `id` as the default for every type in `mimes`.
pub fn mimes_with(list: &str, mimes: &[&str], id: &str) -> String {
    mimes
        .iter()
        .fold(list.to_owned(), |l, m| mime_with(&l, m, id))
}

/// `list` with `id` removed as the default for every type in `mimes`, giving each its
/// previous handler back.
pub fn mimes_without(list: &str, mimes: &[&str], id: &str) -> String {
    mimes
        .iter()
        .fold(list.to_owned(), |l, m| mime_without(&l, m, id))
}

#[cfg(target_os = "linux")]
pub use os::{file_status, set, set_files, status};

#[cfg(target_os = "linux")]
mod os {
    use super::{
        DESKTOP_ID, EDITOR_DESKTOP_ID, FileAssociation, FileAssociationState, GENERATED_KEY,
        OsIntegration, OsIntegrationState, SSH_MIME, desktop_entry, editor_desktop_entry,
        file_types, first_terminal, mime_default, mime_with, mime_without, mimes_with,
        mimes_without, terminals_with, terminals_without,
    };
    use std::path::{Path, PathBuf};
    use std::process::Command;

    fn config_home() -> Option<PathBuf> {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| dirs::home_dir().map(|h| h.join(".config")))
    }

    fn data_home() -> Option<PathBuf> {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| dirs::home_dir().map(|h| h.join(".local/share")))
    }

    fn user_entry(id: &str) -> Option<PathBuf> {
        data_home().map(|d| d.join("applications").join(id))
    }

    /// An installed (package) desktop entry `id`.
    fn system_entry(id: &str) -> Option<PathBuf> {
        let dirs = std::env::var("XDG_DATA_DIRS")
            .ok()
            .filter(|d| !d.is_empty())
            .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
        dirs.split(':')
            .map(|d| Path::new(d).join("applications").join(id))
            .find(|p| p.is_file())
    }

    fn generated(path: &Path) -> bool {
        let marker = format!("{GENERATED_KEY}=true");
        std::fs::read_to_string(path).is_ok_and(|s| s.lines().any(|l| l.trim() == marker))
    }

    /// Makes sure the desktop entry `id` exists, writing `entry(exec, icon)` for this
    /// executable (or AppImage) when no package installed one.
    fn ensure_entry_for(id: &str, entry: fn(&str, &str) -> String) -> Result<(), String> {
        if system_entry(id).is_some() {
            return Ok(());
        }
        let path = user_entry(id).ok_or("no home directory")?;
        if path.is_file() && !generated(&path) {
            return Ok(());
        }
        // An AppImage runs from a temporary mount; the entry must start the image itself.
        let exec = match std::env::var("APPIMAGE") {
            Ok(image) if Path::new(&image).is_file() => image,
            _ => std::env::current_exe()
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .into_owned(),
        };
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, entry(&exec, "termwire")).map_err(|e| e.to_string())?;
        if let Some(dir) = path.parent() {
            let _ = Command::new("update-desktop-database").arg(dir).status();
        }
        Ok(())
    }

    /// Makes sure a desktop entry for Termwire (the terminal) exists.
    fn ensure_entry() -> Result<(), String> {
        ensure_entry_for(DESKTOP_ID, desktop_entry)
    }

    /// Removes the entry `id` if [`ensure_entry_for`] wrote it.
    fn drop_entry(id: &str) {
        if let Some(path) = user_entry(id)
            && generated(&path)
        {
            let _ = std::fs::remove_file(&path);
            if let Some(dir) = path.parent() {
                let _ = Command::new("update-desktop-database").arg(dir).status();
            }
        }
    }

    /// Removes the entry written by [`ensure_entry`] once nothing uses it.
    fn drop_entry_if_unused() {
        if !status().iter().any(|i| i.enabled) {
            drop_entry(DESKTOP_ID);
        }
    }

    /// `xdg-terminals.list` and the desktop-specific lists that exist (`gnome-xdg-terminals.list`).
    fn terminal_lists() -> Vec<PathBuf> {
        let Some(dir) = config_home() else {
            return Vec::new();
        };
        let mut lists = Vec::new();
        for desktop in std::env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .split(':')
            .filter(|d| !d.is_empty() && d.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        {
            let p = dir.join(format!("{}-xdg-terminals.list", desktop.to_lowercase()));
            if p.is_file() {
                lists.push(p);
            }
        }
        lists.push(dir.join("xdg-terminals.list"));
        lists
    }

    fn mimeapps() -> Option<PathBuf> {
        config_home().map(|d| d.join("mimeapps.list"))
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap_or_default()
    }

    fn write(path: &Path, body: &str) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(path, body).map_err(|e| format!("could not write {}: {e}", path.display()))
    }

    /// The default handler of `mime` as `xdg-mime` reports it (empty for none), if `xdg-mime`
    /// is installed and ran.
    fn xdg_default(mime: &str) -> Option<String> {
        let out = Command::new("xdg-mime")
            .args(["query", "default", mime])
            .output()
            .ok()
            .filter(|o| o.status.success())?;
        Some(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }

    fn ssh_default() -> Option<String> {
        match xdg_default(SSH_MIME) {
            Some(handler) => Some(handler).filter(|h| !h.is_empty()),
            None => mimeapps().and_then(|p| mime_default(&read(&p), SSH_MIME)),
        }
    }

    pub fn status() -> Vec<OsIntegrationState> {
        let terminal = terminal_lists()
            .first()
            .is_some_and(|p| first_terminal(&read(p)) == Some(DESKTOP_ID));
        let ssh = ssh_default().as_deref() == Some(DESKTOP_ID);
        vec![
            OsIntegrationState {
                id: OsIntegration::DefaultTerminal,
                enabled: terminal,
                is_default: None,
            },
            OsIntegrationState {
                id: OsIntegration::SshLinks,
                enabled: ssh,
                is_default: None,
            },
        ]
    }

    pub fn set(id: OsIntegration, enabled: bool) -> Result<(), String> {
        match (id, enabled) {
            (OsIntegration::DefaultTerminal, true) => {
                ensure_entry()?;
                for list in terminal_lists() {
                    write(&list, &terminals_with(&read(&list), DESKTOP_ID))?;
                }
                Ok(())
            }
            (OsIntegration::DefaultTerminal, false) => {
                for list in terminal_lists().into_iter().filter(|p| p.is_file()) {
                    write(&list, &terminals_without(&read(&list), DESKTOP_ID))?;
                }
                drop_entry_if_unused();
                Ok(())
            }
            (OsIntegration::SshLinks, true) => {
                ensure_entry()?;
                let ok = Command::new("xdg-mime")
                    .args(["default", DESKTOP_ID, SSH_MIME])
                    .status()
                    .is_ok_and(|s| s.success());
                if !ok {
                    let path = mimeapps().ok_or("no home directory")?;
                    write(&path, &mime_with(&read(&path), SSH_MIME, DESKTOP_ID))?;
                }
                Ok(())
            }
            (OsIntegration::SshLinks, false) => {
                if let Some(path) = mimeapps().filter(|p| p.is_file()) {
                    write(&path, &mime_without(&read(&path), SSH_MIME, DESKTOP_ID))?;
                }
                drop_entry_if_unused();
                Ok(())
            }
            _ => Err("not available on Linux".into()),
        }
    }

    /// Groups whose types open in Termwire's editor: it is the `[Default Applications]`
    /// choice for the group's main type in `~/.config/mimeapps.list`. Where `xdg-mime` says
    /// otherwise (a desktop-specific list wins), Termwire is not the default.
    pub fn file_status() -> Vec<FileAssociationState> {
        let list = mimeapps().map(|p| read(&p)).unwrap_or_default();
        file_types::GROUPS
            .iter()
            .map(|g| {
                let main = g.mime_types[0];
                let enabled = mime_default(&list, main).as_deref() == Some(EDITOR_DESKTOP_ID);
                let is_default = if enabled {
                    xdg_default(main).map(|d| d == EDITOR_DESKTOP_ID)
                } else {
                    None
                };
                FileAssociationState {
                    id: g.id,
                    enabled,
                    is_default,
                }
            })
            .collect()
    }

    /// Makes `Termwire-Editor.desktop` the default for a group's types, or gives them back to
    /// the handlers they had before.
    pub fn set_files(id: FileAssociation, enabled: bool) -> Result<(), String> {
        let group = file_types::group(id).ok_or("not available on Linux")?;
        let path = mimeapps().ok_or("no home directory")?;
        if enabled {
            ensure_entry_for(EDITOR_DESKTOP_ID, editor_desktop_entry)?;
            write(
                &path,
                &mimes_with(&read(&path), group.mime_types, EDITOR_DESKTOP_ID),
            )?;
        } else {
            if path.is_file() {
                write(
                    &path,
                    &mimes_without(&read(&path), group.mime_types, EDITOR_DESKTOP_ID),
                )?;
            }
            if !file_status().iter().any(|g| g.enabled) {
                drop_entry(EDITOR_DESKTOP_ID);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_entry_follows_the_terminal_spec() {
        let e = desktop_entry("/opt/Termwire/termwire", "termwire");
        for line in [
            "Exec=/opt/Termwire/termwire %U",
            "Categories=System;TerminalEmulator;",
            "MimeType=x-scheme-handler/ssh;",
            "X-TerminalArgExec=-e",
            "X-TerminalArgDir=--working-directory=",
            "X-TerminalArgTitle=--title=",
            "X-Termwire-Generated=true",
        ] {
            assert!(e.lines().any(|l| l == line), "missing {line}:\n{e}");
        }
        assert!(e.starts_with("[Desktop Entry]\n"));
    }

    #[test]
    fn exec_arguments_are_quoted() {
        assert_eq!(exec_arg("/usr/bin/termwire"), "/usr/bin/termwire");
        assert_eq!(
            exec_arg("/home/me/Apps/Term Wire.AppImage"),
            "\"/home/me/Apps/Term Wire.AppImage\""
        );
        // `"` → `\"` (Exec quoting) → `\\"` (string escaping).
        assert_eq!(exec_arg("/a\"b"), "\"/a\\\\\"b\"");
        assert_eq!(exec_arg("/a$b"), "\"/a\\\\$b\"");
        assert_eq!(exec_arg("/100%"), "\"/100%%\"");
        assert_eq!(exec_arg(""), "\"\"");
    }

    #[test]
    fn terminal_list_puts_termwire_first() {
        let list = "# my terminals\nkitty.desktop\nTermwire.desktop:new-window\nfoot.desktop\n";
        assert_eq!(first_terminal(list), Some("kitty.desktop"));
        let with = terminals_with(list, DESKTOP_ID);
        assert_eq!(
            with,
            "Termwire.desktop\n# my terminals\nkitty.desktop\nfoot.desktop\n"
        );
        assert_eq!(first_terminal(&with), Some(DESKTOP_ID));
        assert_eq!(terminals_with(&with, DESKTOP_ID), with);
        assert_eq!(
            terminals_without(&with, DESKTOP_ID),
            "# my terminals\nkitty.desktop\nfoot.desktop\n"
        );
        assert_eq!(terminals_with("", DESKTOP_ID), "Termwire.desktop\n");
        assert_eq!(terminals_without("Termwire.desktop\n", DESKTOP_ID), "");
        assert_eq!(first_terminal("+Termwire.desktop\n"), Some(DESKTOP_ID));
        assert_eq!(first_terminal("# none\n\n"), None);
    }

    #[test]
    fn mimeapps_default_for_ssh() {
        let list = "[Added Associations]\nx-scheme-handler/ssh=putty.desktop;\n\n\
                    [Default Applications]\ntext/plain=gedit.desktop;\n\
                    x-scheme-handler/ssh=putty.desktop;\n";
        assert_eq!(
            mime_default(list, SSH_MIME).as_deref(),
            Some("putty.desktop")
        );
        let with = mime_with(list, SSH_MIME, DESKTOP_ID);
        assert_eq!(mime_default(&with, SSH_MIME).as_deref(), Some(DESKTOP_ID));
        // Added associations and other types are untouched.
        assert!(with.contains("[Added Associations]\nx-scheme-handler/ssh=putty.desktop;\n"));
        assert!(with.contains("text/plain=gedit.desktop;\n"));
        assert!(with.contains("x-scheme-handler/ssh=Termwire.desktop;putty.desktop;\n"));
        assert_eq!(with.matches("x-scheme-handler/ssh=").count(), 2);
        // Switching off gives the previous default back.
        let without = mime_without(&with, SSH_MIME, DESKTOP_ID);
        assert_eq!(
            mime_default(&without, SSH_MIME).as_deref(),
            Some("putty.desktop")
        );
        assert!(without.contains("text/plain=gedit.desktop;\n"));
        assert_eq!(
            mime_without(
                "[Default Applications]\nx-scheme-handler/ssh=Termwire.desktop;\n",
                SSH_MIME,
                DESKTOP_ID
            ),
            "[Default Applications]\n"
        );

        let fresh = mime_with("", SSH_MIME, DESKTOP_ID);
        assert_eq!(
            fresh,
            "[Default Applications]\nx-scheme-handler/ssh=Termwire.desktop;\n"
        );
        let shared =
            "[Default Applications]\nx-scheme-handler/ssh=Termwire.desktop;other.desktop;\n";
        assert_eq!(
            mime_without(shared, SSH_MIME, DESKTOP_ID),
            "[Default Applications]\nx-scheme-handler/ssh=other.desktop;\n"
        );
    }

    #[test]
    fn editor_entry_opens_files_with_open() {
        let e = editor_desktop_entry("/home/me/Apps/Term Wire.AppImage", "termwire");
        assert!(e.starts_with("[Desktop Entry]\n"));
        for line in [
            "Exec=\"/home/me/Apps/Term Wire.AppImage\" open %F",
            "NoDisplay=true",
            "X-Termwire-Generated=true",
        ] {
            assert!(e.lines().any(|l| l == line), "missing {line}:\n{e}");
        }
        let mimes = e
            .lines()
            .find_map(|l| l.strip_prefix("MimeType="))
            .expect("MimeType");
        assert!(mimes.starts_with("text/plain;") && mimes.ends_with("application/pdf;"));
        assert!(!mimes.contains("x-scheme-handler") && !mimes.contains("text/html"));
    }

    #[test]
    fn packaged_editor_entry_matches_the_generated_one() {
        let packaged = include_str!("../../../linux/termwire-editor.desktop");
        let generated = editor_desktop_entry("termwire", "termwire");
        let without_marker: String = generated
            .lines()
            .filter(|l| !l.starts_with(GENERATED_KEY))
            .flat_map(|l| [l, "\n"])
            .collect();
        assert_eq!(packaged, without_marker);
    }

    #[test]
    fn mimeapps_defaults_for_a_file_group() {
        let text = file_types::group(FileAssociation::Text).expect("text group");
        let list = "[Default Applications]\ntext/plain=org.gnome.TextEditor.desktop;\n\
                    image/png=org.gnome.Loupe.desktop;\n";
        let with = mimes_with(list, text.mime_types, EDITOR_DESKTOP_ID);
        for m in text.mime_types {
            assert_eq!(
                mime_default(&with, m).as_deref(),
                Some(EDITOR_DESKTOP_ID),
                "{m}"
            );
        }
        assert!(
            with.contains("text/plain=Termwire-Editor.desktop;org.gnome.TextEditor.desktop;\n")
        );
        assert!(with.contains("image/png=org.gnome.Loupe.desktop;\n"));
        // Switching off gives every type its previous handler back, or none.
        let without = mimes_without(&with, text.mime_types, EDITOR_DESKTOP_ID);
        assert_eq!(without, list);
        assert_eq!(
            mimes_without(
                &mimes_with("", text.mime_types, EDITOR_DESKTOP_ID),
                text.mime_types,
                EDITOR_DESKTOP_ID
            ),
            "[Default Applications]\n"
        );
    }
}
