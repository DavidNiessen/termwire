// SPDX-License-Identifier: GPL-3.0-or-later
//! The font families installed on this computer, offered by the appearance settings for the
//! interface, headings and the terminal.

use serde::Serialize;
use specta::Type;

use crate::error::{CmdError, CmdResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemFont {
    pub family: String,
    /// Whether the family has a fixed-width face (for the terminal and editor).
    pub monospace: bool,
}

/// One entry per family, sorted by name (case-insensitive). Hidden system families (named with
/// a leading dot on macOS) and empty names are left out.
fn families(faces: impl IntoIterator<Item = (String, bool)>) -> Vec<SystemFont> {
    let mut by_name = std::collections::BTreeMap::<String, SystemFont>::new();
    for (family, monospace) in faces {
        let family = family.trim().to_owned();
        if family.is_empty() || family.starts_with('.') {
            continue;
        }
        by_name
            .entry(family.to_lowercase())
            .and_modify(|f| f.monospace |= monospace)
            .or_insert(SystemFont { family, monospace });
    }
    by_name.into_values().collect()
}

#[cfg(desktop)]
fn list() -> Vec<SystemFont> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    families(db.faces().filter_map(|face| {
        // The English name where the font has several.
        let name = face
            .families
            .iter()
            .find(|(_, lang)| *lang == fontdb::Language::English_UnitedStates)
            .or_else(|| face.families.first())?;
        Some((name.0.clone(), face.monospaced))
    }))
}

#[cfg(mobile)]
fn list() -> Vec<SystemFont> {
    Vec::new()
}

/// Lists the font families installed on this computer (none on mobile). Runs off the main
/// thread: it reads the header of every font file.
#[tauri::command]
#[specta::specta]
pub async fn system_fonts() -> CmdResult<Vec<SystemFont>> {
    tauri::async_runtime::spawn_blocking(list)
        .await
        .map_err(|e| CmdError::internal(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn families_are_unique_sorted_and_visible() {
        let fonts = families([
            ("JetBrains Mono".to_owned(), true),
            ("Inter".to_owned(), false),
            (".SF NS".to_owned(), false),
            ("inter".to_owned(), false),
            ("Fira Code".to_owned(), false),
            ("Fira Code".to_owned(), true),
            ("  ".to_owned(), false),
        ]);
        let names: Vec<_> = fonts.iter().map(|f| f.family.as_str()).collect();
        assert_eq!(names, ["Fira Code", "Inter", "JetBrains Mono"]);
        assert!(fonts[0].monospace, "a family is monospace if any face is");
        assert!(!fonts[1].monospace);
    }

    #[cfg(desktop)]
    #[test]
    fn lists_without_failing() {
        // Whatever is installed (CI images may have few fonts); it must not panic.
        let _ = list();
    }
}
