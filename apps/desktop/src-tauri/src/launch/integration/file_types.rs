// SPDX-License-Identifier: GPL-3.0-or-later
//! The file types Termwire offers to open in its editor (Settings → Editor → Open files with
//! Termwire), in groups, with what each OS needs to know about them: extensions (Windows, and
//! macOS, which looks up their types at run time) and MIME types (Linux).
//!
//! Only types the editor's viewers show (see `fileTypes.ts`) are listed. Types another program
//! should run or show are left out on purpose: `.bat`, `.cmd`, `.exe`, `.html`, `.desktop`,
//! `.command` and `.tool` (macOS hands shell scripts to the "Open shell scripts" setting).

use crate::launch::types::FileAssociation;

/// One group of file types with a switch of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileGroup {
    pub id: FileAssociation,
    /// Windows ProgID the group's extensions point at.
    pub prog_id: &'static str,
    /// The type name Windows shows for these files.
    pub type_name: &'static str,
    /// File name extensions, lower case without the dot. The first one tells whether Termwire
    /// is the default (Windows, macOS).
    pub extensions: &'static [&'static str],
    /// MIME types (Linux). The first one tells whether Termwire is the default.
    pub mime_types: &'static [&'static str],
}

/// Every group, in display order.
pub const GROUPS: [FileGroup; 6] = [
    FileGroup {
        id: FileAssociation::Text,
        prog_id: "Termwire.Text",
        type_name: "Text file",
        extensions: &[
            "txt",
            "text",
            "log",
            "nfo",
            "c",
            "h",
            "cpp",
            "cc",
            "cxx",
            "hpp",
            "hh",
            "hxx",
            "cs",
            "fs",
            "fsx",
            "java",
            "kt",
            "kts",
            "scala",
            "swift",
            "m",
            "mm",
            "go",
            "rs",
            "py",
            "pyi",
            "rb",
            "pl",
            "pm",
            "php",
            "lua",
            "r",
            "jl",
            "dart",
            "ex",
            "exs",
            "clj",
            "cljs",
            "js",
            "mjs",
            "cjs",
            "jsx",
            "ts",
            "tsx",
            "mts",
            "cts",
            "css",
            "scss",
            "sass",
            "less",
            "sql",
            "graphql",
            "gql",
            "proto",
            "tf",
            "tfvars",
            "hcl",
            "diff",
            "patch",
            "sh",
            "bash",
            "zsh",
            "fish",
            "ps1",
            "psm1",
            "psd1",
            "vb",
            "tcl",
            "coffee",
            "sol",
            "rst",
            "dockerfile",
        ],
        mime_types: &[
            "text/plain",
            "text/x-log",
            "text/x-csrc",
            "text/x-chdr",
            "text/x-c++src",
            "text/x-c++hdr",
            "text/x-csharp",
            "text/x-java",
            "text/x-kotlin",
            "text/x-scala",
            "text/x-swift",
            "text/x-objcsrc",
            "text/x-go",
            "text/rust",
            "text/x-python",
            "text/x-python3",
            "application/x-ruby",
            "application/x-perl",
            "application/x-php",
            "text/x-lua",
            "text/x-r",
            "text/x-dart",
            "text/x-elixir",
            "text/x-clojure",
            "text/javascript",
            "application/javascript",
            "text/jsx",
            "application/x-typescript",
            "text/x-typescript",
            "text/css",
            "text/x-scss",
            "text/x-sass",
            "text/x-less",
            "application/sql",
            "text/x-sql",
            "application/graphql",
            "text/x-protobuf",
            "text/x-diff",
            "text/x-patch",
            "application/x-shellscript",
            "text/x-shellscript",
            "application/x-powershell",
            "text/x-tcl",
            "text/x-rst",
            "text/x-dockerfile",
            "text/x-makefile",
            "text/x-cmake",
        ],
    },
    FileGroup {
        id: FileAssociation::Markdown,
        prog_id: "Termwire.Markdown",
        type_name: "Markdown document",
        extensions: &[
            "md", "markdown", "mdown", "mkd", "mkdn", "mdwn", "mdtext", "mdx",
        ],
        mime_types: &["text/markdown", "text/x-markdown"],
    },
    FileGroup {
        id: FileAssociation::Data,
        prog_id: "Termwire.Data",
        type_name: "Data file",
        extensions: &[
            "json",
            "jsonc",
            "json5",
            "jsonl",
            "ndjson",
            "yaml",
            "yml",
            "toml",
            "xml",
            "xsd",
            "xsl",
            "xslt",
            "ini",
            "cfg",
            "conf",
            "cnf",
            "properties",
            "env",
            "csv",
            "tsv",
            "editorconfig",
            "gitignore",
            "gitattributes",
        ],
        mime_types: &[
            "application/json",
            "application/x-ndjson",
            "application/yaml",
            "application/x-yaml",
            "text/x-yaml",
            "application/toml",
            "application/xml",
            "text/xml",
            "application/x-wine-extension-ini",
            "text/x-java-properties",
            "text/csv",
            "text/tab-separated-values",
        ],
    },
    FileGroup {
        id: FileAssociation::Images,
        prog_id: "Termwire.Image",
        type_name: "Image",
        extensions: &[
            "png", "jpg", "jpeg", "jfif", "gif", "webp", "avif", "bmp", "ico", "svg", "apng",
        ],
        mime_types: &[
            "image/png",
            "image/jpeg",
            "image/gif",
            "image/webp",
            "image/avif",
            "image/bmp",
            "image/vnd.microsoft.icon",
            "image/svg+xml",
            "image/apng",
        ],
    },
    FileGroup {
        id: FileAssociation::Media,
        prog_id: "Termwire.Media",
        type_name: "Video or audio file",
        extensions: &[
            "mp4", "m4v", "webm", "mov", "ogv", "mkv", "mp3", "m4a", "aac", "wav", "ogg", "oga",
            "opus", "flac",
        ],
        mime_types: &[
            "video/mp4",
            "video/x-m4v",
            "video/webm",
            "video/quicktime",
            "video/ogg",
            "video/x-matroska",
            "audio/mpeg",
            "audio/mp4",
            "audio/x-m4a",
            "audio/aac",
            "audio/wav",
            "audio/x-wav",
            "audio/ogg",
            "audio/x-vorbis+ogg",
            "audio/x-opus+ogg",
            "audio/flac",
            "audio/x-flac",
        ],
    },
    FileGroup {
        id: FileAssociation::Pdf,
        prog_id: "Termwire.Pdf",
        type_name: "PDF document",
        extensions: &["pdf"],
        mime_types: &["application/pdf"],
    },
];

/// The group behind `id` (`None` for [`FileAssociation::OpenWithMenu`]).
pub fn group(id: FileAssociation) -> Option<&'static FileGroup> {
    GROUPS.iter().find(|g| g.id == id)
}

/// Every MIME type of every group, in order (the `MimeType` key of the editor's desktop entry).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn all_mime_types() -> impl Iterator<Item = &'static str> {
    GROUPS.iter().flat_map(|g| g.mime_types.iter().copied())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn groups_do_not_overlap() {
        let mut exts = HashSet::new();
        let mut mimes = HashSet::new();
        for g in &GROUPS {
            assert!(!g.extensions.is_empty() && !g.mime_types.is_empty());
            for e in g.extensions {
                assert!(exts.insert(*e), "{e} is in two groups");
                assert_eq!(*e, e.to_lowercase());
                assert!(!e.starts_with('.') && !e.contains(['\\', '/', ' ']));
            }
            for m in g.mime_types {
                assert!(mimes.insert(*m), "{m} is in two groups");
                assert!(m.contains('/') && !m.contains([';', ' ']));
            }
            assert!(g.prog_id.starts_with("Termwire."));
            assert_eq!(group(g.id), Some(g));
        }
        assert_eq!(group(FileAssociation::OpenWithMenu), None);
    }

    #[test]
    fn leaves_out_what_should_run_elsewhere() {
        for g in &GROUPS {
            for e in [
                "exe", "bat", "cmd", "com", "vbs", "lnk", "url", "html", "htm", "desktop",
                "command", "tool", "app",
            ] {
                assert!(!g.extensions.contains(&e), "{e} must not be claimed");
            }
            for m in ["text/html", "application/x-desktop", "inode/directory"] {
                assert!(!g.mime_types.contains(&m), "{m} must not be claimed");
            }
        }
    }

    #[test]
    fn first_types_are_the_main_ones() {
        let first: Vec<_> = GROUPS
            .iter()
            .map(|g| (g.extensions[0], g.mime_types[0]))
            .collect();
        assert_eq!(
            first,
            [
                ("txt", "text/plain"),
                ("md", "text/markdown"),
                ("json", "application/json"),
                ("png", "image/png"),
                ("mp4", "video/mp4"),
                ("pdf", "application/pdf"),
            ]
        );
    }
}
