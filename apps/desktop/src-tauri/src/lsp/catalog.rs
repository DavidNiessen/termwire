// SPDX-License-Identifier: GPL-3.0-or-later
//! The language servers Termwire installs itself ("managed" servers), pinned like the local AI
//! model (`crates/local-ai/src/catalog.rs`): every download is an exact URL with its size and
//! SHA-256, and Node-based servers come with an npm lockfile that pins every package and its
//! integrity hash. Updating a server is a reviewed code change.
//!
//! # Provenance of the pinned values (2026-12-03)
//!
//! * GitHub release assets (rust-analyzer, clangd, lua-language-server, marksman, taplo): the
//!   newest release's assets were downloaded and hashed with SHA-256; the sizes are their exact
//!   lengths.
//! * terraform-ls: downloaded and hashed, and compared with HashiCorp's
//!   `terraform-ls_<version>_SHA256SUMS` (they match).
//! * Kotlin LSP (JetBrains' `kotlin-server`, build 271.3588.0): the standalone archives linked
//!   from `RELEASES.md` of `github.com/Kotlin/kotlin-lsp`, downloaded and hashed; the digests
//!   match the `.sha256` file published next to each, and the sizes are their exact lengths.
//!   The macOS `.sit` archives are zip files.
//! * Node.js: the SHA-256s are from `https://nodejs.org/dist/<version>/SHASUMS256.txt`; the
//!   linux-x64 and win-x64 archives were also downloaded and hashed (they match). Sizes are the
//!   `Content-Length` of each archive.
//! * npm lockfiles (`lsp-catalog/<server>/package-lock.json`): generated with
//!   `npm install --package-lock-only --ignore-scripts` against `registry.npmjs.org`; each
//!   package carries its registry `integrity` (SHA-512), which `npm ci` checks.
//!
//! An entry whose digest is not a well-formed SHA-256 (such as `TODO(verify)`) is refused at
//! install time ([`Asset::is_verified`]), as is a lockfile with a package that has no integrity
//! hash or comes from another registry ([`check_lockfile`]).
//!
//! # Where files come from
//!
//! `github.com` release downloads (and the GitHub asset hosts they redirect to),
//! `releases.hashicorp.com`, `download.jetbrains.com` (and the CDN it redirects to),
//! `nodejs.org` and, for npm packages, `registry.npmjs.org`
//! ([`download_policy`], [`NPM_REGISTRY`]).

use verified_download::{GITHUB_RELEASE_HOSTS, UrlPolicy, is_sha256_hex};

/// The npm registry Node-based servers are installed from (and the only one).
pub const NPM_REGISTRY: &str = "https://registry.npmjs.org/";

/// Hosts managed servers and the Node.js runtime are downloaded from, besides GitHub releases.
const OTHER_HOSTS: &[&str] = &[
    "releases.hashicorp.com",
    "download.jetbrains.com",
    "download-cdn.jetbrains.com",
    "nodejs.org",
];

/// The hosts the downloader may fetch catalog files from (HTTPS only, checked on redirects).
pub fn download_policy() -> UrlPolicy {
    let exact: Vec<&str> = GITHUB_RELEASE_HOSTS
        .iter()
        .chain(OTHER_HOSTS)
        .copied()
        .collect();
    UrlPolicy::new(&exact, &[])
}

/// An operating system and CPU a download is built for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Platform {
    LinuxX64,
    LinuxArm64,
    MacosX64,
    MacosArm64,
    WindowsX64,
    WindowsArm64,
}

impl Platform {
    #[cfg(test)]
    pub const ALL: [Self; 6] = [
        Self::LinuxX64,
        Self::LinuxArm64,
        Self::MacosX64,
        Self::MacosArm64,
        Self::WindowsX64,
        Self::WindowsArm64,
    ];

    /// The platform this binary runs on, if downloads exist for it.
    pub fn current() -> Option<Self> {
        Self::of(std::env::consts::OS, std::env::consts::ARCH)
    }

    fn of(os: &str, arch: &str) -> Option<Self> {
        Some(match (os, arch) {
            ("linux", "x86_64") => Self::LinuxX64,
            ("linux", "aarch64") => Self::LinuxArm64,
            ("macos", "x86_64") => Self::MacosX64,
            ("macos", "aarch64") => Self::MacosArm64,
            ("windows", "x86_64") => Self::WindowsX64,
            ("windows", "aarch64") => Self::WindowsArm64,
            _ => return None,
        })
    }

    #[cfg(test)]
    pub fn is_windows(self) -> bool {
        matches!(self, Self::WindowsX64 | Self::WindowsArm64)
    }
}

/// How a download is packed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// A zip archive, unpacked into the install folder.
    Zip,
    /// A gzip-compressed tar archive, unpacked into the install folder.
    TarGz,
    /// One gzip-compressed program, unpacked to [`Asset::exec`].
    Gz,
    /// The program itself, stored as [`Asset::exec`].
    Binary,
}

/// One pinned download.
#[derive(Debug)]
pub struct Asset {
    /// The platforms it runs on (Windows on Arm also runs x64 programs, so an x64 build serves
    /// both where there is no Arm build).
    pub platforms: &'static [Platform],
    pub url: &'static str,
    /// Exact size in bytes.
    pub size: u64,
    /// Lowercase hex SHA-256 of the download.
    pub sha256: &'static str,
    pub format: Format,
    /// The program, relative to the install folder (`/`-separated).
    pub exec: &'static str,
}

impl Asset {
    /// Whether the asset carries a well-formed pinned digest and size; others are refused
    /// (fail closed). (The downloader's [`download_policy`] allows HTTPS only.)
    pub fn is_verified(&self) -> bool {
        is_sha256_hex(self.sha256) && self.size > 0
    }

    /// The file name of the download (the last URL segment).
    pub fn file_name(&self) -> &'static str {
        self.url.rsplit('/').next().unwrap_or(self.url)
    }
}

/// How a managed server is installed.
#[derive(Debug)]
pub enum Install {
    /// One download per platform.
    Download(&'static [Asset]),
    /// npm packages installed with `npm ci` from a pinned lockfile, run by the managed Node.js
    /// runtime ([`NODE`]): `node <install folder>/<script> <args>`.
    Npm {
        package_json: &'static str,
        lockfile: &'static str,
        /// The server's entry script, relative to the install folder.
        script: &'static str,
    },
}

/// A language server Termwire can install.
#[derive(Debug)]
pub struct Managed {
    /// The id of the known server (`KNOWN` in `lsp/mod.rs`).
    pub id: &'static str,
    /// The pinned version (also the install folder's name).
    pub version: &'static str,
    pub install: Install,
    /// Arguments that start the server over standard input and output.
    pub args: &'static [&'static str],
    /// SPDX id (or a short note) of the server's license.
    pub license: &'static str,
}

impl Managed {
    /// The download for `platform` (`None` for npm packages, which run everywhere Node does).
    pub fn asset(&self, platform: Platform) -> Option<&'static Asset> {
        match &self.install {
            Install::Download(assets) => assets.iter().find(|a| a.platforms.contains(&platform)),
            Install::Npm { .. } => None,
        }
    }

    /// Whether Termwire can install the server on `platform`.
    pub fn supports(&self, platform: Platform) -> bool {
        match &self.install {
            Install::Download(_) => self.asset(platform).is_some(),
            Install::Npm { .. } => NODE.asset(platform).is_some(),
        }
    }

    /// Whether everything the install on `platform` downloads is pinned.
    pub fn is_verified(&self, platform: Platform) -> bool {
        match &self.install {
            Install::Download(_) => self.asset(platform).is_some_and(Asset::is_verified),
            Install::Npm { lockfile, .. } => {
                NODE.asset(platform).is_some_and(Asset::is_verified)
                    && check_lockfile(lockfile).is_ok()
            }
        }
    }

    pub fn needs_node(&self) -> bool {
        matches!(self.install, Install::Npm { .. })
    }

    /// Bytes downloaded to install it on `platform` (npm packages: unknown, 0).
    pub fn download_size(&self, platform: Platform) -> u64 {
        self.asset(platform).map_or(0, |a| a.size)
    }
}

/// The Node.js runtime that runs the Node-based servers.
#[derive(Debug)]
pub struct NodeRuntime {
    pub version: &'static str,
    pub assets: &'static [Asset],
}

impl NodeRuntime {
    pub fn asset(&self, platform: Platform) -> Option<&'static Asset> {
        self.assets.iter().find(|a| a.platforms.contains(&platform))
    }

    /// The npm command line script bundled with `asset` (relative to the install folder):
    /// `<dir>/lib/node_modules/npm/bin/npm-cli.js` next to `<dir>/bin/node`, or
    /// `<dir>/node_modules/npm/bin/npm-cli.js` next to `<dir>/node.exe` on Windows.
    pub fn npm_cli(asset: &Asset) -> String {
        let exec = asset.exec;
        let (dir, name) = exec.rsplit_once('/').unwrap_or(("", exec));
        let npm = "node_modules/npm/bin/npm-cli.js";
        let join = |d: &str, rest: &str| {
            if d.is_empty() {
                rest.to_owned()
            } else {
                format!("{d}/{rest}")
            }
        };
        if name.eq_ignore_ascii_case("node.exe") {
            join(dir, npm)
        } else {
            let top = dir
                .strip_suffix("bin")
                .map_or(dir, |d| d.trim_end_matches('/'));
            join(top, &format!("lib/{npm}"))
        }
    }
}

use Platform::{LinuxArm64, LinuxX64, MacosArm64, MacosX64, WindowsArm64, WindowsX64};

/// Node.js 24 LTS ("Krypton").
pub const NODE: NodeRuntime = NodeRuntime {
    version: "24.23.0",
    assets: &[
        Asset {
            platforms: &[LinuxX64],
            url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-linux-x64.tar.gz",
            size: 58_497_812,
            sha256: "87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a",
            format: Format::TarGz,
            exec: "node-v24.23.0-linux-x64/bin/node",
        },
        Asset {
            platforms: &[LinuxArm64],
            url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-linux-arm64.tar.gz",
            size: 58_175_392,
            sha256: "bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd",
            format: Format::TarGz,
            exec: "node-v24.23.0-linux-arm64/bin/node",
        },
        Asset {
            platforms: &[MacosX64],
            url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-darwin-x64.tar.gz",
            size: 54_567_909,
            sha256: "fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666",
            format: Format::TarGz,
            exec: "node-v24.23.0-darwin-x64/bin/node",
        },
        Asset {
            platforms: &[MacosArm64],
            url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-darwin-arm64.tar.gz",
            size: 53_173_205,
            sha256: "fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6",
            format: Format::TarGz,
            exec: "node-v24.23.0-darwin-arm64/bin/node",
        },
        Asset {
            platforms: &[WindowsX64],
            url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-win-x64.zip",
            size: 37_837_704,
            sha256: "7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772",
            format: Format::Zip,
            exec: "node-v24.23.0-win-x64/node.exe",
        },
        Asset {
            platforms: &[WindowsArm64],
            url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-win-arm64.zip",
            size: 33_988_768,
            sha256: "aae1d7736df4a9ba8d29aa4e15690b067f3444d19c1988ffddc9edfa7e9fc348",
            format: Format::Zip,
            exec: "node-v24.23.0-win-arm64/node.exe",
        },
    ],
};

/// Every managed server.
pub const MANAGED: &[Managed] = &[
    Managed {
        id: "rust-analyzer",
        version: "2026-11-30",
        args: &[],
        license: "MIT OR Apache-2.0",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://github.com/rust-lang/rust-analyzer/releases/download/2026-11-30/rust-analyzer-x86_64-unknown-linux-gnu.gz",
                size: 15_754_079,
                sha256: "15adb90cfe2abc96b96806de31f644e3230cc47e632c3da9af1912d0f53f1ba7",
                format: Format::Gz,
                exec: "rust-analyzer",
            },
            Asset {
                platforms: &[LinuxArm64],
                url: "https://github.com/rust-lang/rust-analyzer/releases/download/2026-11-30/rust-analyzer-aarch64-unknown-linux-gnu.gz",
                size: 15_192_179,
                sha256: "963b8bbe50952e433ac93d9158050605b6453953aa8ad729d1b6d2930f644fc7",
                format: Format::Gz,
                exec: "rust-analyzer",
            },
            Asset {
                platforms: &[MacosX64],
                url: "https://github.com/rust-lang/rust-analyzer/releases/download/2026-11-30/rust-analyzer-x86_64-apple-darwin.gz",
                size: 15_061_747,
                sha256: "99e52ed45f12012fd008b3060c03613aecf27088fcf7f7cad40fcd6a6b675e41",
                format: Format::Gz,
                exec: "rust-analyzer",
            },
            Asset {
                platforms: &[MacosArm64],
                url: "https://github.com/rust-lang/rust-analyzer/releases/download/2026-11-30/rust-analyzer-aarch64-apple-darwin.gz",
                size: 14_382_831,
                sha256: "117f70bf115bb3a280606e1b38d72ebf3782c8ba47d1ed1c71c58d302c2f047a",
                format: Format::Gz,
                exec: "rust-analyzer",
            },
            Asset {
                platforms: &[WindowsX64],
                url: "https://github.com/rust-lang/rust-analyzer/releases/download/2026-11-30/rust-analyzer-x86_64-pc-windows-msvc.zip",
                size: 18_174_482,
                sha256: "54c1103bd2e9fa94a9814aebd053f0dd9a80a3b260830e5333ce448cbfc18a61",
                format: Format::Zip,
                exec: "rust-analyzer.exe",
            },
            Asset {
                platforms: &[WindowsArm64],
                url: "https://github.com/rust-lang/rust-analyzer/releases/download/2026-11-30/rust-analyzer-aarch64-pc-windows-msvc.zip",
                size: 16_264_612,
                sha256: "07abc1db32bb3886c4c46a25f2cdb7a126ea13c7cb6c13b37bc8ea53f698c67b",
                format: Format::Zip,
                exec: "rust-analyzer.exe",
            },
        ]),
    },
    Managed {
        id: "typescript",
        version: "6.1.0",
        args: &["--stdio"],
        license: "Apache-2.0",
        install: Install::Npm {
            package_json: include_str!("../../lsp-catalog/typescript/package.json"),
            lockfile: include_str!("../../lsp-catalog/typescript/package-lock.json"),
            script: "node_modules/typescript-language-server/lib/cli.mjs",
        },
    },
    Managed {
        id: "pyright",
        version: "1.1.414",
        args: &["--stdio"],
        license: "MIT",
        install: Install::Npm {
            package_json: include_str!("../../lsp-catalog/pyright/package.json"),
            lockfile: include_str!("../../lsp-catalog/pyright/package-lock.json"),
            script: "node_modules/pyright/langserver.index.js",
        },
    },
    Managed {
        id: "clangd",
        version: "23.1.0",
        args: &[],
        license: "Apache-2.0 WITH LLVM-exception",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://github.com/clangd/clangd/releases/download/23.1.0/clangd-linux-23.1.0.zip",
                size: 117_949_007,
                sha256: "e53b1a96196095faedb7642cf64964f7fb9ad4a0c1f00dd2c172a3d9dcbafdfd",
                format: Format::Zip,
                exec: "clangd_23.1.0/bin/clangd",
            },
            Asset {
                platforms: &[MacosX64, MacosArm64],
                url: "https://github.com/clangd/clangd/releases/download/23.1.0/clangd-mac-23.1.0.zip",
                size: 100_060_151,
                sha256: "1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253",
                format: Format::Zip,
                exec: "clangd_23.1.0/bin/clangd",
            },
            Asset {
                platforms: &[WindowsX64, WindowsArm64],
                url: "https://github.com/clangd/clangd/releases/download/23.1.0/clangd-windows-23.1.0.zip",
                size: 29_690_805,
                sha256: "23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810",
                format: Format::Zip,
                exec: "clangd_23.1.0/bin/clangd.exe",
            },
        ]),
    },
    Managed {
        id: "bash",
        version: "5.8.1",
        args: &["start"],
        license: "MIT",
        install: Install::Npm {
            package_json: include_str!("../../lsp-catalog/bash/package.json"),
            lockfile: include_str!("../../lsp-catalog/bash/package-lock.json"),
            script: "node_modules/bash-language-server/out/cli.js",
        },
    },
    Managed {
        id: "yaml",
        version: "2.0.0",
        args: &["--stdio"],
        license: "MIT",
        install: Install::Npm {
            package_json: include_str!("../../lsp-catalog/yaml/package.json"),
            lockfile: include_str!("../../lsp-catalog/yaml/package-lock.json"),
            script: "node_modules/yaml-language-server/bin/yaml-language-server",
        },
    },
    Managed {
        id: "lua",
        version: "3.19.2",
        args: &[],
        license: "MIT",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://github.com/LuaLS/lua-language-server/releases/download/3.19.2/lua-language-server-3.19.2-linux-x64.tar.gz",
                size: 3_696_210,
                sha256: "93ad326b10f6c00911dd8c450fa098332dbd8f9f45d1052f5636a2d54479b947",
                format: Format::TarGz,
                exec: "bin/lua-language-server",
            },
            Asset {
                platforms: &[LinuxArm64],
                url: "https://github.com/LuaLS/lua-language-server/releases/download/3.19.2/lua-language-server-3.19.2-linux-arm64.tar.gz",
                size: 2_633_728,
                sha256: "17b8e401a874440adeb649e5024c364f2bb9d15156c74a40e56d1ae9a1b2e4f2",
                format: Format::TarGz,
                exec: "bin/lua-language-server",
            },
            Asset {
                platforms: &[MacosX64],
                url: "https://github.com/LuaLS/lua-language-server/releases/download/3.19.2/lua-language-server-3.19.2-darwin-x64.tar.gz",
                size: 2_337_043,
                sha256: "6f2174ece5ec63bcd9d5b22b2c902445c1cd9045fafe48c62602448ebf4c09cc",
                format: Format::TarGz,
                exec: "bin/lua-language-server",
            },
            Asset {
                platforms: &[MacosArm64],
                url: "https://github.com/LuaLS/lua-language-server/releases/download/3.19.2/lua-language-server-3.19.2-darwin-arm64.tar.gz",
                size: 3_286_148,
                sha256: "79149584320a23bd5fcd5bc31f47a1975acd8a4560a0e89036bb1016fa61687f",
                format: Format::TarGz,
                exec: "bin/lua-language-server",
            },
            Asset {
                platforms: &[WindowsX64, WindowsArm64],
                url: "https://github.com/LuaLS/lua-language-server/releases/download/3.19.2/lua-language-server-3.19.2-win32-x64.zip",
                size: 4_455_290,
                sha256: "4a3dc851b3b31e7b75a23f645d1ba4a2137579a55f5fa4edbb17a3e2a6254044",
                format: Format::Zip,
                exec: "bin/lua-language-server.exe",
            },
        ]),
    },
    Managed {
        id: "marksman",
        version: "2026-02-08",
        args: &["server"],
        license: "MIT",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://github.com/artempyanykh/marksman/releases/download/2026-02-08/marksman-linux-x64",
                size: 22_500_875,
                sha256: "be5098e8213219269c47fc0d916a66fa31ce0602ec967475c722260aabf26087",
                format: Format::Binary,
                exec: "marksman",
            },
            Asset {
                platforms: &[LinuxArm64],
                url: "https://github.com/artempyanykh/marksman/releases/download/2026-02-08/marksman-linux-arm64",
                size: 21_851_058,
                sha256: "db8e124527f7f8048e3e6c91821b9c52ef173d92c01e47d221bf1337afd962fb",
                format: Format::Binary,
                exec: "marksman",
            },
            Asset {
                platforms: &[MacosX64, MacosArm64],
                url: "https://github.com/artempyanykh/marksman/releases/download/2026-02-08/marksman-macos",
                size: 43_856_208,
                sha256: "6a801c17b5ac0dba69787c5282b3b3bd416e66c96253fae098d311c6bbd1833b",
                format: Format::Binary,
                exec: "marksman",
            },
            Asset {
                platforms: &[WindowsX64, WindowsArm64],
                url: "https://github.com/artempyanykh/marksman/releases/download/2026-02-08/marksman.exe",
                size: 20_502_938,
                sha256: "a6d05beb08ebe41b0a9f09c98a438540421436fa5531424c22e0bb1d22529705",
                format: Format::Binary,
                exec: "marksman.exe",
            },
        ]),
    },
    Managed {
        id: "taplo",
        version: "0.10.0",
        args: &["lsp", "stdio"],
        license: "MIT",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-linux-x86_64.gz",
                size: 5_116_068,
                sha256: "8fe196b894ccf9072f98d4e1013a180306e17d244830b03986ee5e8eabeb6156",
                format: Format::Gz,
                exec: "taplo",
            },
            Asset {
                platforms: &[LinuxArm64],
                url: "https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-linux-aarch64.gz",
                size: 4_631_779,
                sha256: "033681d01eec8376c3fd38fa3703c79316f5e14bb013d859943b60a07bccdcc3",
                format: Format::Gz,
                exec: "taplo",
            },
            Asset {
                platforms: &[MacosX64],
                url: "https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-darwin-x86_64.gz",
                size: 4_921_954,
                sha256: "898122cde3a0b1cd1cbc2d52d3624f23338218c91b5ddb71518236a4c2c10ef2",
                format: Format::Gz,
                exec: "taplo",
            },
            Asset {
                platforms: &[MacosArm64],
                url: "https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-darwin-aarch64.gz",
                size: 4_616_415,
                sha256: "713734314c3e71894b9e77513c5349835eefbd52908445a0d73b0c7dc469347d",
                format: Format::Gz,
                exec: "taplo",
            },
            Asset {
                platforms: &[WindowsX64],
                url: "https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-windows-x86_64.zip",
                size: 5_182_591,
                sha256: "1615eed140039bd58e7089109883b1c434de5d6de8f64a993e6e8c80ca57bdf9",
                format: Format::Zip,
                exec: "taplo.exe",
            },
            Asset {
                platforms: &[WindowsArm64],
                url: "https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-windows-aarch64.zip",
                size: 4_810_289,
                sha256: "65a50c5d3b78f6014e6bc6d64eb6dc1d4992bc236589c9bb29e5609fc3454674",
                format: Format::Zip,
                exec: "taplo.exe",
            },
        ]),
    },
    Managed {
        id: "php",
        version: "1.18.5",
        args: &["--stdio"],
        // Intelephense is free to use, with optional paid features; not open source.
        license: "proprietary (free to use)",
        install: Install::Npm {
            package_json: include_str!("../../lsp-catalog/php/package.json"),
            lockfile: include_str!("../../lsp-catalog/php/package-lock.json"),
            script: "node_modules/intelephense/lib/intelephense.js",
        },
    },
    Managed {
        id: "terraform",
        version: "0.39.1",
        args: &["serve"],
        license: "MPL-2.0",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://releases.hashicorp.com/terraform-ls/0.39.1/terraform-ls_0.39.1_linux_amd64.zip",
                size: 34_430_497,
                sha256: "fe2a158e4a1a8ec8047dae9e06c439b468412aa579929ba28b2e1258cedef9c0",
                format: Format::Zip,
                exec: "terraform-ls",
            },
            Asset {
                platforms: &[LinuxArm64],
                url: "https://releases.hashicorp.com/terraform-ls/0.39.1/terraform-ls_0.39.1_linux_arm64.zip",
                size: 33_677_998,
                sha256: "a72a6d9f72580cfc30cc06d3c973fd5f55790f62e3ddb195998435070d9af36d",
                format: Format::Zip,
                exec: "terraform-ls",
            },
            Asset {
                platforms: &[MacosX64],
                url: "https://releases.hashicorp.com/terraform-ls/0.39.1/terraform-ls_0.39.1_darwin_amd64.zip",
                size: 34_858_367,
                sha256: "25814afdbec9163de4ad8db58960195b9fc65ddc5405a5df7163bbdbd08b5325",
                format: Format::Zip,
                exec: "terraform-ls",
            },
            Asset {
                platforms: &[MacosArm64],
                url: "https://releases.hashicorp.com/terraform-ls/0.39.1/terraform-ls_0.39.1_darwin_arm64.zip",
                size: 34_111_708,
                sha256: "07748aa989fc3b9f6e4538ff83bc2e607ebc20c7587ce6556ae555d631e70b1b",
                format: Format::Zip,
                exec: "terraform-ls",
            },
            Asset {
                platforms: &[WindowsX64],
                url: "https://releases.hashicorp.com/terraform-ls/0.39.1/terraform-ls_0.39.1_windows_amd64.zip",
                size: 34_579_670,
                sha256: "bb8523b2e109c2ad719dbf6245c4be035386e322cb44e8f01c74b1caa4680efb",
                format: Format::Zip,
                exec: "terraform-ls.exe",
            },
            Asset {
                platforms: &[WindowsArm64],
                url: "https://releases.hashicorp.com/terraform-ls/0.39.1/terraform-ls_0.39.1_windows_arm64.zip",
                size: 33_739_821,
                sha256: "0b6fe711414f29eeaaa09509fcb073e1f3269705e2de87a8b8ce7e77bc43fb6c",
                format: Format::Zip,
                exec: "terraform-ls.exe",
            },
        ]),
    },
    Managed {
        id: "kotlin",
        version: "271.3588.0",
        args: &["--stdio"],
        // The repository is Apache-2.0; the server also holds closed parts of JetBrains'
        // products (its README), and comes with its own Java runtime (JetBrains Runtime).
        license: "Apache-2.0 and proprietary (JetBrains, free to use)",
        install: Install::Download(&[
            Asset {
                platforms: &[LinuxX64],
                url: "https://download.jetbrains.com/language-server/kotlin-server/271.3588.0/kotlin-server-271.3588.0.tar.gz",
                size: 375_052_873,
                sha256: "0232cf959ff59e138c7ce2e8665018ca4622cad1088d63aa727e5b4f6ce73717",
                format: Format::TarGz,
                exec: "kotlin-server-271.3588.0/bin/intellij-server",
            },
            Asset {
                platforms: &[LinuxArm64],
                url: "https://download.jetbrains.com/language-server/kotlin-server/271.3588.0/kotlin-server-271.3588.0-aarch64.tar.gz",
                size: 374_031_720,
                sha256: "a31835754904fb6286a974bb415edbde971a19fb81646fd431601f57cf33ff52",
                format: Format::TarGz,
                exec: "kotlin-server-271.3588.0/bin/intellij-server",
            },
            Asset {
                platforms: &[MacosX64],
                url: "https://download.jetbrains.com/language-server/kotlin-server/271.3588.0/kotlin-server-271.3588.0.sit",
                size: 367_589_528,
                sha256: "75685e727b7bb0adcc9d17d9a955d108e4bf6e6c19a6ec838d97315da50cb85a",
                format: Format::Zip,
                exec: "kotlin-server-271.3588.0/bin/intellij-server",
            },
            Asset {
                platforms: &[MacosArm64],
                url: "https://download.jetbrains.com/language-server/kotlin-server/271.3588.0/kotlin-server-271.3588.0-aarch64.sit",
                size: 365_630_939,
                sha256: "db72f02b4a70936133d66ffbe7540bbed1da3740ab4822dc6684edd04e51b296",
                format: Format::Zip,
                exec: "kotlin-server-271.3588.0/bin/intellij-server",
            },
            Asset {
                platforms: &[WindowsX64],
                url: "https://download.jetbrains.com/language-server/kotlin-server/271.3588.0/kotlin-server-271.3588.0.win.zip",
                size: 368_758_361,
                sha256: "ef08ed2c0453e34a99214e6f1185de300c83a11971ad232762cad745f37f46ec",
                format: Format::Zip,
                exec: "bin/intellij-server.exe",
            },
            Asset {
                platforms: &[WindowsArm64],
                url: "https://download.jetbrains.com/language-server/kotlin-server/271.3588.0/kotlin-server-271.3588.0-aarch64.win.zip",
                size: 348_255_122,
                sha256: "854479efc0dca4b79812f44259fce14933346f990cb1187e8edc3ed914590fdd",
                format: Format::Zip,
                exec: "bin/intellij-server.exe",
            },
        ]),
    },
    Managed {
        id: "dockerfile",
        version: "0.15.0",
        args: &["--stdio"],
        license: "MIT",
        install: Install::Npm {
            package_json: include_str!("../../lsp-catalog/dockerfile/package.json"),
            lockfile: include_str!("../../lsp-catalog/dockerfile/package-lock.json"),
            script: "node_modules/dockerfile-language-server-nodejs/bin/docker-langserver",
        },
    },
];

/// The managed entry of known server `id`.
pub fn managed(id: &str) -> Option<&'static Managed> {
    MANAGED.iter().find(|m| m.id == id)
}

/// Checks an npm lockfile before `npm ci` runs it: lockfile version 2 or 3, and every package
/// resolved from [`NPM_REGISTRY`] with a SHA-512 integrity hash (so `npm ci` verifies each one).
pub fn check_lockfile(lockfile: &str) -> Result<(), String> {
    let v: serde_json::Value =
        serde_json::from_str(lockfile).map_err(|e| format!("not JSON: {e}"))?;
    let version = v
        .get("lockfileVersion")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    if !(2..=3).contains(&version) {
        return Err(format!("unsupported lockfileVersion {version}"));
    }
    let packages = v
        .get("packages")
        .and_then(serde_json::Value::as_object)
        .ok_or("no packages")?;
    let mut count = 0;
    for (path, p) in packages {
        if path.is_empty() {
            continue;
        }
        if !path.starts_with("node_modules/") || path.contains("..") || path.contains('\\') {
            return Err(format!("unexpected package path {path}"));
        }
        if p.get("link").and_then(serde_json::Value::as_bool) == Some(true) {
            return Err(format!("{path} is a link"));
        }
        let resolved = p
            .get("resolved")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if !resolved.starts_with(NPM_REGISTRY) {
            return Err(format!("{path} is not from {NPM_REGISTRY}"));
        }
        let integrity = p
            .get("integrity")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if !integrity.starts_with("sha512-") {
            return Err(format!("{path} has no SHA-512 integrity"));
        }
        count += 1;
    }
    if count == 0 {
        return Err("no packages".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_entry_is_pinned_and_verified() {
        for m in MANAGED {
            assert!(super::super::known(m.id).is_some(), "{} is not known", m.id);
            for p in Platform::ALL {
                if m.supports(p) {
                    assert!(m.is_verified(p), "{} on {p:?} is not verified", m.id);
                }
            }
            if let Install::Download(assets) = &m.install {
                for a in *assets {
                    assert!(a.is_verified(), "{}", a.url);
                    assert!(a.url.starts_with("https://"), "{}", a.url);
                    assert!(a.url.contains(m.version), "{}: {}", m.id, a.url);
                    assert!(!a.exec.starts_with('/') && !a.exec.contains(".."));
                    assert!(!a.exec.contains('\\'));
                    let windows = a.platforms.iter().any(|p| p.is_windows());
                    assert_eq!(
                        windows,
                        std::path::Path::new(a.exec)
                            .extension()
                            .is_some_and(|e| e == "exe"),
                        "{}: Windows programs end in .exe",
                        a.url
                    );
                    assert!(a.platforms.iter().all(|p| p.is_windows() == windows));
                    download_policy()
                        .check(&url::Url::parse(a.url).expect("url"))
                        .expect("allowed host");
                    if a.format == Format::Binary || a.format == Format::Gz {
                        assert!(!a.exec.contains('/'), "a single program sits at the top");
                    }
                }
                // No two downloads for one platform.
                for p in Platform::ALL {
                    assert!(assets.iter().filter(|a| a.platforms.contains(&p)).count() <= 1);
                }
                // Every desktop platform except Linux on Arm (clangd) has a build.
                for p in Platform::ALL {
                    assert!(
                        m.supports(p) || (m.id == "clangd" && p == LinuxArm64),
                        "{} has no build for {p:?}",
                        m.id
                    );
                }
            }
            assert!(!m.license.is_empty());
            assert!(
                m.version
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
            );
        }
        let ids: HashSet<_> = MANAGED.iter().map(|m| m.id).collect();
        assert_eq!(ids.len(), MANAGED.len());
    }

    #[test]
    fn node_runtime_is_pinned_for_every_platform() {
        for p in Platform::ALL {
            let a = NODE.asset(p).expect("a Node.js build");
            assert!(a.is_verified());
            assert!(a.url.starts_with("https://nodejs.org/dist/v24.23.0/"));
            assert!(a.exec.contains(NODE.version));
            download_policy()
                .check(&url::Url::parse(a.url).expect("url"))
                .expect("allowed host");
        }
        let linux = NODE.asset(LinuxX64).expect("linux");
        assert_eq!(
            NodeRuntime::npm_cli(linux),
            "node-v24.23.0-linux-x64/lib/node_modules/npm/bin/npm-cli.js"
        );
        let windows = NODE.asset(WindowsX64).expect("windows");
        assert_eq!(
            NodeRuntime::npm_cli(windows),
            "node-v24.23.0-win-x64/node_modules/npm/bin/npm-cli.js"
        );
    }

    #[test]
    fn node_lockfiles_parse_and_pin_every_package() {
        for m in MANAGED {
            let Install::Npm {
                package_json,
                lockfile,
                script,
            } = &m.install
            else {
                continue;
            };
            check_lockfile(lockfile).unwrap_or_else(|e| panic!("{}: {e}", m.id));
            let pkg: serde_json::Value = serde_json::from_str(package_json).expect("package.json");
            let lock: serde_json::Value = serde_json::from_str(lockfile).expect("lockfile");
            let deps = pkg["dependencies"].as_object().expect("dependencies");
            assert_eq!(&lock["packages"][""]["dependencies"], &pkg["dependencies"]);
            for (name, version) in deps {
                let version = version.as_str().expect("version");
                assert!(
                    version.chars().all(|c| c.is_ascii_digit() || c == '.'),
                    "{}: {name} must be an exact version",
                    m.id
                );
                assert_eq!(
                    lock["packages"][format!("node_modules/{name}")]["version"].as_str(),
                    Some(version)
                );
            }
            // The server's package is the one the entry script belongs to, at the pinned version.
            let package = script
                .strip_prefix("node_modules/")
                .and_then(|s| s.split('/').next())
                .expect("script inside node_modules");
            assert_eq!(
                lock["packages"][format!("node_modules/{package}")]["version"].as_str(),
                Some(m.version),
                "{}",
                m.id
            );
            assert!(!m.args.is_empty());
        }
    }

    #[test]
    fn lockfile_check_rejects_unpinned_packages() {
        let lock = |entry: &str| {
            format!(r#"{{"lockfileVersion":3,"packages":{{"":{{}},"node_modules/a":{entry}}}}}"#)
        };
        let good = lock(
            r#"{"resolved":"https://registry.npmjs.org/a/-/a-1.0.0.tgz","integrity":"sha512-abc"}"#,
        );
        assert!(check_lockfile(&good).is_ok());
        assert!(
            check_lockfile(&lock(
                r#"{"resolved":"https://registry.npmjs.org/a/-/a-1.0.0.tgz"}"#
            ))
            .is_err()
        );
        assert!(
            check_lockfile(&lock(
                r#"{"resolved":"https://evil.example/a.tgz","integrity":"sha512-abc"}"#
            ))
            .is_err()
        );
        assert!(check_lockfile(&lock(r#"{"resolved":"https://registry.npmjs.org/a/-/a-1.0.0.tgz","integrity":"sha1-abc"}"#)).is_err());
        assert!(
            check_lockfile(&lock(
                r#"{"link":true,"resolved":"https://registry.npmjs.org/a","integrity":"sha512-a"}"#
            ))
            .is_err()
        );
        assert!(check_lockfile(r#"{"lockfileVersion":1,"packages":{}}"#).is_err());
        assert!(check_lockfile("not json").is_err());
        assert!(check_lockfile(r#"{"lockfileVersion":3,"packages":{"":{}}}"#).is_err());
    }

    #[test]
    fn unverified_entries_are_refused() {
        let a = Asset {
            platforms: &[LinuxX64],
            url: "https://github.com/x/y/releases/download/1/x.gz",
            size: 10,
            sha256: "TODO(verify)",
            format: Format::Gz,
            exec: "x",
        };
        assert!(!a.is_verified());
        let m = Managed {
            id: "x",
            version: "1",
            install: Install::Download(std::slice::from_ref(Box::leak(Box::new(a)))),
            args: &[],
            license: "MIT",
        };
        assert!(m.supports(LinuxX64));
        assert!(!m.is_verified(LinuxX64));
        assert!(!m.supports(MacosArm64));
    }

    #[test]
    fn platforms() {
        assert_eq!(Platform::of("linux", "x86_64"), Some(LinuxX64));
        assert_eq!(Platform::of("macos", "aarch64"), Some(MacosArm64));
        assert_eq!(Platform::of("windows", "aarch64"), Some(WindowsArm64));
        assert_eq!(Platform::of("freebsd", "x86_64"), None);
        assert_eq!(Platform::of("linux", "riscv64"), None);
        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        assert_eq!(Platform::current(), Some(LinuxX64));
    }

    #[test]
    fn download_hosts() {
        let p = download_policy();
        let ok = |u: &str| p.check(&url::Url::parse(u).expect("url")).is_ok();
        assert!(ok("https://github.com/a/b/releases/download/1/x"));
        assert!(ok("https://release-assets.githubusercontent.com/x"));
        assert!(ok("https://nodejs.org/dist/v1/x"));
        assert!(ok("https://releases.hashicorp.com/x"));
        assert!(ok("https://download.jetbrains.com/language-server/x"));
        assert!(ok("https://download-cdn.jetbrains.com/language-server/x"));
        assert!(!ok("https://plugins.jetbrains.com/x"));
        assert!(
            !ok("https://registry.npmjs.org/x"),
            "npm downloads its own packages"
        );
        assert!(!ok("https://raw.githubusercontent.com/x"));
        assert!(!ok("https://huggingface.co/x"));
        assert!(!ok("http://nodejs.org/x"));
    }
}
