// SPDX-License-Identifier: GPL-3.0-or-later
//! Installing, finding and removing managed language servers.
//!
//! Layout below `<app data>/lsp/`:
//!
//! * `<server id>/<version>/`: an installed server, with `.termwire-lsp.json` (which program
//!   runs it, and with which arguments).
//! * `node/<version>/`: the Node.js runtime of the Node-based servers.
//! * `.downloads/`: downloads (`.part` files are resumed); a download is deleted once it is
//!   installed.
//! * `.staging/`: installs in progress. A server is unpacked (or `npm ci` runs) there, checked,
//!   and then renamed into `<server id>/<version>`, so an install folder is always complete.
//!   Leftovers of an interrupted install are deleted by the next one.
//! * `.npm-cache/`: npm's cache during `npm ci` (deleted afterwards).
//!
//! npm runs with the managed Node.js only, from a clean environment: no user, global or project
//! `.npmrc` (each an empty file of its own in the staging folder: npm refuses to load one file
//! twice), the registry pinned to
//! [`NPM_REGISTRY`], no install scripts, no audit or funding requests.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use verified_download::{CancellationToken, DownloadSpec, Downloader};

use super::catalog::{self, Asset, Install, Managed, NODE, NPM_REGISTRY, NodeRuntime, Platform};
use super::extract::{self, Limits};

/// The file in an install folder that says how to start the server.
const MANIFEST: &str = ".termwire-lsp.json";
/// The id of the Node.js runtime's folder.
pub const NODE_ID: &str = "node";

/// What failed.
#[derive(Debug)]
pub enum InstallError {
    Cancelled,
    /// Not available here (platform, unverified entry).
    Unsupported(String),
    /// Another install of the same server is running.
    Busy,
    Failed(String),
}

impl std::fmt::Display for InstallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => f.write_str("cancelled"),
            Self::Busy => f.write_str("this language server is already being installed"),
            Self::Unsupported(m) | Self::Failed(m) => f.write_str(m),
        }
    }
}

impl From<std::io::Error> for InstallError {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::Interrupted {
            Self::Cancelled
        } else {
            Self::Failed(e.to_string())
        }
    }
}

impl From<verified_download::Error> for InstallError {
    fn from(e: verified_download::Error) -> Self {
        match e {
            verified_download::Error::Cancelled => Self::Cancelled,
            e => Self::Failed(format!("download failed: {e}")),
        }
    }
}

type Result<T> = std::result::Result<T, InstallError>;

/// What an install is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LspInstallStep {
    /// Downloading the Node.js runtime.
    Runtime,
    /// Downloading the server.
    Download,
    /// Unpacking.
    Unpack,
    /// `npm ci`.
    Packages,
}

/// Progress of an install: the step and how far the whole install is (`0..=1`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LspInstallProgress {
    pub step: LspInstallStep,
    pub fraction: f64,
}

/// How an installed server starts (`.termwire-lsp.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Manifest {
    /// The program (or, with `node`, the script), relative to the install folder.
    exec: String,
    args: Vec<String>,
    /// Run `exec` with the managed Node.js.
    #[serde(default)]
    node: bool,
}

/// The command that starts a managed server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub version: String,
}

/// A managed server (or the runtime) on disk.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InstalledState {
    /// The installed version (the newest folder with a manifest; the catalog's if present).
    pub version: Option<String>,
    /// Bytes used by all of its folders.
    pub disk: u64,
}

/// Installs and finds managed servers below one folder.
#[derive(Debug)]
pub struct Installer {
    root: PathBuf,
    downloader: Downloader,
    platform: Option<Platform>,
    node: &'static NodeRuntime,
    limits: Limits,
    /// Running installs (and removals, see [`Self::hold`]) by server id.
    busy: Mutex<HashMap<String, Busy>>,
    /// One runtime install at a time.
    node_lock: tokio::sync::Mutex<()>,
}

/// An install, or a removal, of one id that is under way.
#[derive(Debug)]
struct Busy {
    cancel: CancellationToken,
    /// Changes (closes) when it is over.
    done: tokio::sync::watch::Receiver<()>,
    /// Files are being removed, not installed.
    removing: bool,
}

/// Ids whose files are being removed (see [`Installer::hold`]): installs of them are refused
/// as busy until it is dropped.
#[must_use]
pub struct Hold<'a> {
    installer: &'a Installer,
    ids: Vec<String>,
    _done: tokio::sync::watch::Sender<()>,
}

impl Drop for Hold<'_> {
    fn drop(&mut self) {
        let mut busy = self.installer.busy.lock();
        for id in &self.ids {
            busy.remove(id);
        }
    }
}

/// Removes `path` if it exists.
/// Runs file work (removing a whole folder tree, say) on a blocking thread rather than on
/// the async runtime.
async fn off_runtime(f: impl FnOnce() -> std::io::Result<()> + Send + 'static) -> Result<()> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| InstallError::Failed(e.to_string()))?
        .map_err(Into::into)
}

fn remove_dir(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Bytes below `path` (links are not followed).
pub fn disk_usage(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if !meta.is_dir() {
        return meta.len();
    }
    std::fs::read_dir(path).map_or(0, |entries| {
        entries
            .filter_map(std::result::Result::ok)
            .map(|e| disk_usage(&e.path()))
            .sum()
    })
}

/// `rel` (`/`-separated, from a manifest or the catalog) below `dir`, if it stays inside.
fn inside(dir: &Path, rel: &str) -> Option<PathBuf> {
    let parts = crate::commands::archive_read::safe_parts(rel, cfg!(windows))?;
    if parts.is_empty() {
        return None;
    }
    let mut p = dir.to_path_buf();
    p.extend(parts);
    Some(p)
}

fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && !s.starts_with('.')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// Environment variables passed on to npm: the system's basics and proxy settings.
const NPM_ENV_PASS: &[&str] = &[
    "SystemRoot",
    "SYSTEMROOT",
    "windir",
    "ComSpec",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "NO_PROXY",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
];

impl Installer {
    /// An installer below `<app_data>/lsp` for this platform.
    pub fn new(app_data: &Path) -> std::result::Result<Self, String> {
        let downloader = Downloader::new(
            catalog::download_policy(),
            concat!("termwire/", env!("CARGO_PKG_VERSION")),
        )
        .map_err(|e| e.to_string())?;
        Ok(Self::with(
            app_data.join("lsp"),
            downloader,
            Platform::current(),
            &NODE,
        ))
    }

    fn with(
        root: PathBuf,
        downloader: Downloader,
        platform: Option<Platform>,
        node: &'static NodeRuntime,
    ) -> Self {
        Self {
            root,
            downloader,
            platform,
            node,
            limits: Limits::DEFAULT,
            busy: Mutex::default(),
            node_lock: tokio::sync::Mutex::new(()),
        }
    }

    /// The folder everything is installed in.
    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn platform(&self) -> Option<Platform> {
        self.platform
    }

    pub fn node_runtime(&self) -> &'static NodeRuntime {
        self.node
    }

    fn version_dir(&self, id: &str, version: &str) -> PathBuf {
        self.root.join(id).join(version)
    }

    fn read_manifest(dir: &Path) -> Option<Manifest> {
        let text = std::fs::read_to_string(dir.join(MANIFEST)).ok()?;
        serde_json::from_str(&text).ok()
    }

    /// The versions of `id` with a manifest, the catalog's `preferred` first.
    fn installed_versions(&self, id: &str, preferred: &str) -> Vec<String> {
        let mut out: Vec<String> = std::fs::read_dir(self.root.join(id))
            .map(|entries| {
                entries
                    .filter_map(std::result::Result::ok)
                    .filter_map(|e| e.file_name().to_str().map(str::to_owned))
                    .filter(|v| valid_name(v))
                    .filter(|v| self.version_dir(id, v).join(MANIFEST).is_file())
                    .collect()
            })
            .unwrap_or_default();
        out.sort();
        out.reverse();
        if let Some(i) = out.iter().position(|v| v == preferred) {
            let v = out.remove(i);
            out.insert(0, v);
        }
        out
    }

    /// What is on disk for server (or runtime) `id`, whose catalog version is `version`.
    pub fn state(&self, id: &str, version: &str) -> InstalledState {
        InstalledState {
            version: self.installed_versions(id, version).into_iter().next(),
            disk: disk_usage(&self.root.join(id)),
        }
    }

    /// The managed Node.js program, if the catalog's version is installed.
    pub fn node_program(&self) -> Option<PathBuf> {
        let dir = self.version_dir(NODE_ID, self.node.version);
        let manifest = Self::read_manifest(&dir)?;
        let program = inside(&dir, &manifest.exec)?;
        program.is_file().then_some(program)
    }

    /// The command that starts `m` from its managed install, if it is installed (and, for a
    /// Node-based server, the runtime too).
    pub fn command(&self, m: &Managed) -> Option<ManagedCommand> {
        for version in self.installed_versions(m.id, m.version) {
            let dir = self.version_dir(m.id, &version);
            let Some(manifest) = Self::read_manifest(&dir) else {
                continue;
            };
            let Some(exec) = inside(&dir, &manifest.exec).filter(|p| p.is_file()) else {
                continue;
            };
            if manifest.node {
                let node = self.node_program()?;
                let mut args = vec![exec.to_string_lossy().into_owned()];
                args.extend(manifest.args);
                return Some(ManagedCommand {
                    program: node,
                    args,
                    version,
                });
            }
            return Some(ManagedCommand {
                program: exec,
                args: manifest.args,
                version,
            });
        }
        None
    }

    /// Cancels a running install of `id`.
    pub fn cancel(&self, id: &str) {
        if let Some(b) = self.busy.lock().get(id) {
            b.cancel.cancel();
        }
    }

    /// Whether `id` is being installed.
    pub fn installing(&self, id: &str) -> bool {
        self.busy.lock().get(id).is_some_and(|b| !b.removing)
    }

    /// Cancels the installs of `ids` and waits for them to end, then holds the ids until the
    /// returned [`Hold`] is dropped: installs of them are refused meanwhile, so their files can
    /// be removed without an install putting files back.
    pub async fn hold(&self, ids: &[&str]) -> Hold<'_> {
        let (done, rx) = tokio::sync::watch::channel(());
        loop {
            let waiting = {
                let mut busy = self.busy.lock();
                let waiting: Vec<_> = ids
                    .iter()
                    .filter_map(|id| busy.get(*id))
                    .map(|b| {
                        b.cancel.cancel();
                        b.done.clone()
                    })
                    .collect();
                if waiting.is_empty() {
                    for id in ids {
                        busy.insert(
                            (*id).to_owned(),
                            Busy {
                                cancel: CancellationToken::new(),
                                done: rx.clone(),
                                removing: true,
                            },
                        );
                    }
                    return Hold {
                        installer: self,
                        ids: ids.iter().map(|id| (*id).to_owned()).collect(),
                        _done: done,
                    };
                }
                waiting
            };
            for mut w in waiting {
                while w.changed().await.is_ok() {}
            }
        }
    }

    /// Installs `m` (and the Node.js runtime it needs), reporting progress. Returns the
    /// installed version.
    pub async fn install<F>(&self, m: &'static Managed, on_progress: F) -> Result<String>
    where
        F: FnMut(LspInstallProgress) + Send,
    {
        let cancel = CancellationToken::new();
        let (done, rx) = tokio::sync::watch::channel(());
        {
            let mut busy = self.busy.lock();
            if busy.contains_key(m.id) {
                return Err(InstallError::Busy);
            }
            busy.insert(
                m.id.to_owned(),
                Busy {
                    cancel: cancel.clone(),
                    done: rx,
                    removing: false,
                },
            );
        }
        let result = self.install_inner(m, on_progress, &cancel).await;
        // Over: removed before it says so, so whoever waits finds the id free.
        self.busy.lock().remove(m.id);
        drop(done);
        result
    }

    async fn install_inner<F>(
        &self,
        m: &'static Managed,
        mut on_progress: F,
        cancel: &CancellationToken,
    ) -> Result<String>
    where
        F: FnMut(LspInstallProgress) + Send,
    {
        let platform = self.platform.ok_or_else(|| {
            InstallError::Unsupported(
                "Termwire cannot install language servers on this system".into(),
            )
        })?;
        if !valid_name(m.id) || !valid_name(m.version) {
            return Err(InstallError::Unsupported(format!(
                "{}: invalid catalog entry",
                m.id
            )));
        }
        match &m.install {
            Install::Download(_) => {
                let asset = m.asset(platform).ok_or_else(|| {
                    InstallError::Unsupported(format!("{} has no build for this system", m.id))
                })?;
                let mut report = |step, f: f64| {
                    on_progress(LspInstallProgress {
                        step,
                        fraction: f.clamp(0.0, 1.0),
                    });
                };
                self.install_asset(
                    m.id,
                    m.version,
                    asset,
                    &m.args.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>(),
                    (0.0, 1.0),
                    LspInstallStep::Download,
                    &mut report,
                    cancel,
                )
                .await?;
            }
            Install::Npm {
                package_json,
                lockfile,
                script,
            } => {
                catalog::check_lockfile(lockfile).map_err(|e| {
                    InstallError::Unsupported(format!(
                        "{}: the pinned packages are not verified ({e})",
                        m.id
                    ))
                })?;
                let mut report = |step, f: f64| {
                    on_progress(LspInstallProgress {
                        step,
                        fraction: f.clamp(0.0, 1.0),
                    });
                };
                let need_runtime = self.node_program().is_none();
                let packages_from = if need_runtime { 0.6 } else { 0.0 };
                if need_runtime {
                    self.ensure_node(platform, (0.0, 0.6), &mut report, cancel)
                        .await?;
                }
                if self.command(m).is_some_and(|c| c.version == m.version) {
                    report(LspInstallStep::Packages, 1.0);
                    return Ok(m.version.to_owned());
                }
                report(LspInstallStep::Packages, packages_from + 0.05);
                self.install_packages(m, package_json, lockfile, script, cancel)
                    .await?;
                report(LspInstallStep::Packages, 1.0);
            }
        }
        Ok(m.version.to_owned())
    }

    /// Downloads the Node.js runtime unless it is installed.
    async fn ensure_node(
        &self,
        platform: Platform,
        range: (f64, f64),
        report: &mut (impl FnMut(LspInstallStep, f64) + Send),
        cancel: &CancellationToken,
    ) -> Result<()> {
        let _guard = self.node_lock.lock().await;
        if self.node_program().is_some() {
            return Ok(());
        }
        let asset = self.node.asset(platform).ok_or_else(|| {
            InstallError::Unsupported("Node.js has no build for this system".into())
        })?;
        self.install_asset(
            NODE_ID,
            self.node.version,
            asset,
            &[],
            range,
            LspInstallStep::Runtime,
            report,
            cancel,
        )
        .await
    }

    /// Downloads, verifies and unpacks `asset` into `<id>/<version>`.
    #[allow(clippy::too_many_arguments)]
    async fn install_asset(
        &self,
        id: &str,
        version: &str,
        asset: &'static Asset,
        args: &[String],
        (from, to): (f64, f64),
        step: LspInstallStep,
        report: &mut (impl FnMut(LspInstallStep, f64) + Send),
        cancel: &CancellationToken,
    ) -> Result<()> {
        if !asset.is_verified() {
            return Err(InstallError::Unsupported(format!(
                "{id} {version} has no verified SHA-256 pinned; refusing to install it"
            )));
        }
        let span = to - from;
        let download = self
            .root
            .join(".downloads")
            .join(format!("{id}-{version}-{}", asset.file_name()));
        let spec = DownloadSpec {
            url: asset.url.to_owned(),
            size: asset.size,
            sha256: asset.sha256.to_owned(),
        };
        report(step, from);
        self.downloader
            .download(
                &spec,
                &download,
                |p| report(step, from + span * 0.85 * p.fraction()),
                cancel,
            )
            .await?;
        report(LspInstallStep::Unpack, from + span * 0.88);
        let staging = self.staging(id, version).await?;
        let manifest = Manifest {
            exec: asset.exec.to_owned(),
            args: args.to_vec(),
            node: false,
        };
        let (format, limits, exec) = (asset.format, self.limits, asset.exec);
        let (src, dest, token) = (download.clone(), staging.clone(), cancel.clone());
        let unpacked = tokio::task::spawn_blocking(move || {
            extract::unpack(format, &src, &dest, exec, limits, &token)?;
            std::fs::write(
                dest.join(MANIFEST),
                serde_json::to_vec(&manifest).map_err(std::io::Error::other)?,
            )
        })
        .await
        .map_err(|e| InstallError::Failed(e.to_string()))?;
        if let Err(e) = unpacked {
            let _ = off_runtime(move || remove_dir(&staging)).await;
            return Err(e.into());
        }
        self.finish(id, version, &staging).await?;
        if let Err(e) = std::fs::remove_file(&download) {
            tracing::debug!(error = %e, "could not delete the download");
        }
        report(step, to);
        Ok(())
    }

    /// A fresh staging folder for `<id>/<version>`.
    async fn staging(&self, id: &str, version: &str) -> Result<PathBuf> {
        let staging = self.root.join(".staging").join(format!("{id}-{version}"));
        let dir = staging.clone();
        off_runtime(move || {
            remove_dir(&dir)?;
            std::fs::create_dir_all(&dir)
        })
        .await?;
        Ok(staging)
    }

    /// Moves a complete `staging` folder to `<id>/<version>` and removes other versions.
    async fn finish(&self, id: &str, version: &str, staging: &Path) -> Result<()> {
        let (target, parent) = (self.version_dir(id, version), self.root.join(id));
        let (staging, version) = (staging.to_owned(), version.to_owned());
        off_runtime(move || {
            remove_dir(&target)?;
            std::fs::create_dir_all(&parent)?;
            std::fs::rename(staging, &target)?;
            if let Ok(entries) = std::fs::read_dir(&parent) {
                for e in entries.filter_map(std::result::Result::ok) {
                    if e.file_name() != std::ffi::OsStr::new(&version) {
                        // A program still running (Windows) keeps its folder until the next
                        // time.
                        if let Err(err) = remove_dir(&e.path()) {
                            tracing::debug!(error = %err, "could not remove an old version");
                        }
                    }
                }
            }
            Ok(())
        })
        .await
    }

    /// `npm ci` with the pinned lockfile into `<id>/<version>`.
    async fn install_packages(
        &self,
        m: &Managed,
        package_json: &str,
        lockfile: &str,
        script: &str,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let node = self
            .node_program()
            .ok_or_else(|| InstallError::Failed("Node.js is not installed".into()))?;
        let node_dir = self.version_dir(NODE_ID, self.node.version);
        let platform = self
            .platform
            .ok_or_else(|| InstallError::Unsupported("no platform".into()))?;
        let asset = self.node.asset(platform).ok_or_else(|| {
            InstallError::Unsupported("Node.js has no build for this system".into())
        })?;
        let npm = inside(&node_dir, &NodeRuntime::npm_cli(asset))
            .filter(|p| p.is_file())
            .ok_or_else(|| {
                InstallError::Failed("npm is missing from the Node.js runtime".into())
            })?;
        let staging = self.staging(m.id, m.version).await?;
        let cache = self.root.join(".npm-cache");
        let result = self
            .run_npm(
                &node,
                &npm,
                &staging,
                &cache,
                package_json,
                lockfile,
                cancel,
            )
            .await
            .and_then(|()| {
                if inside(&staging, script).is_some_and(|p| p.is_file()) {
                    Ok(())
                } else {
                    Err(InstallError::Failed(format!("npm installed no {script}")))
                }
            })
            .and_then(|()| {
                let manifest = Manifest {
                    exec: script.to_owned(),
                    args: m.args.iter().map(|a| (*a).to_owned()).collect(),
                    node: true,
                };
                std::fs::write(
                    staging.join(MANIFEST),
                    serde_json::to_vec(&manifest)
                        .map_err(|e| InstallError::Failed(e.to_string()))?,
                )?;
                Ok(())
            });
        let _ = off_runtime(move || remove_dir(&cache)).await;
        if let Err(e) = result {
            let removed = staging.clone();
            let _ = off_runtime(move || remove_dir(&removed)).await;
            return Err(e);
        }
        self.finish(m.id, m.version, &staging).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_npm(
        &self,
        node: &Path,
        npm: &Path,
        staging: &Path,
        cache: &Path,
        package_json: &str,
        lockfile: &str,
        cancel: &CancellationToken,
    ) -> Result<()> {
        std::fs::write(staging.join("package.json"), package_json)?;
        std::fs::write(staging.join("package-lock.json"), lockfile)?;
        // Empty user, global and project configuration, each its own file (npm stops with
        // "double-loading config" when two of them are the same file).
        let npmrc = NpmConfig {
            user: staging.join(".npmrc-user"),
            global: staging.join(".npmrc-global"),
        };
        for f in [&npmrc.user, &npmrc.global, &staging.join(".npmrc")] {
            std::fs::write(f, "")?;
        }
        std::fs::create_dir_all(cache)?;
        let mut cmd = tokio::process::Command::new(node);
        cmd.arg(npm)
            .args([
                "ci",
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
                "--omit=dev",
                "--no-update-notifier",
            ])
            .arg(format!("--registry={NPM_REGISTRY}"))
            .current_dir(staging)
            .env_clear()
            .envs(npm_env(node, &npmrc, cache, &self.root))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| InstallError::Failed(format!("npm could not start: {e}")))?;
        let stderr = child.stderr.take();
        let output = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(mut s) = stderr {
                use tokio::io::AsyncReadExt;
                let _ = s.read_to_end(&mut buf).await;
            }
            buf
        });
        let status = tokio::select! {
            biased;
            () = cancel.cancelled() => {
                let _ = child.kill().await;
                return Err(InstallError::Cancelled);
            }
            s = child.wait() => s?,
        };
        if status.success() {
            return Ok(());
        }
        let err = output.await.unwrap_or_default();
        let text = String::from_utf8_lossy(&err);
        let tail: Vec<&str> = text
            .lines()
            .filter(|l| !l.trim().is_empty())
            .rev()
            .take(6)
            .collect();
        let tail: Vec<&str> = tail.into_iter().rev().collect();
        Err(InstallError::Failed(format!(
            "npm ci failed ({status}): {}",
            tail.join("\n")
        )))
    }

    /// Removes the managed install of `id` (a server or [`NODE_ID`]). An install of it that
    /// is under way is to be ended first (see [`Self::hold`]).
    pub fn uninstall(&self, id: &str) -> Result<()> {
        if !valid_name(id) {
            return Err(InstallError::Failed(format!("invalid id {id}")));
        }
        remove_dir(&self.root.join(id))?;
        Ok(())
    }

    /// Removes every managed server, the runtime, downloads and leftovers. Installs under way
    /// are to be ended first (see [`Self::hold`]).
    pub fn uninstall_all(&self) -> Result<()> {
        remove_dir(&self.root)?;
        Ok(())
    }
}

/// The (empty) user and global configuration files npm reads.
struct NpmConfig {
    user: PathBuf,
    global: PathBuf,
}

/// The environment npm runs with.
fn npm_env(node: &Path, npmrc: &NpmConfig, cache: &Path, home: &Path) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = NPM_ENV_PASS
        .iter()
        .filter_map(|k| std::env::var(k).ok().map(|v| ((*k).to_owned(), v)))
        .collect();
    let node_dir = node.parent().unwrap_or(node);
    let path = std::env::var_os("PATH").unwrap_or_default();
    let joined = std::env::join_paths(
        std::iter::once(node_dir.to_path_buf()).chain(std::env::split_paths(&path)),
    )
    .unwrap_or_default();
    let s = |p: &Path| p.to_string_lossy().into_owned();
    env.extend([
        ("PATH".into(), joined.to_string_lossy().into_owned()),
        ("HOME".into(), s(home)),
        ("USERPROFILE".into(), s(home)),
        ("npm_config_userconfig".into(), s(&npmrc.user)),
        ("npm_config_globalconfig".into(), s(&npmrc.global)),
        ("npm_config_registry".into(), NPM_REGISTRY.into()),
        ("npm_config_cache".into(), s(cache)),
        ("npm_config_ignore_scripts".into(), "true".into()),
        ("npm_config_update_notifier".into(), "false".into()),
        ("npm_config_fund".into(), "false".into()),
        ("npm_config_audit".into(), "false".into()),
    ]);
    env
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::catalog::Format;
    use crate::lsp::extract::tests::tar_gz;
    use sha2::{Digest, Sha256};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use verified_download::{UrlPolicy, part_path};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, Request, ResponseTemplate};

    fn leak<T>(v: T) -> &'static T {
        Box::leak(Box::new(v))
    }

    fn leak_str(s: String) -> &'static str {
        Box::leak(s.into_boxed_str())
    }

    fn sha(data: &[u8]) -> &'static str {
        leak_str(hex::encode(Sha256::digest(data)))
    }

    fn here() -> Platform {
        Platform::current().unwrap_or(Platform::LinuxX64)
    }

    fn asset(server: &MockServer, file: &str, data: &[u8], format: Format, exec: &str) -> Asset {
        Asset {
            platforms: leak(Platform::ALL),
            url: leak_str(format!("{}/{file}", server.uri())),
            size: data.len() as u64,
            sha256: sha(data),
            format,
            exec: leak_str(exec.to_owned()),
        }
    }

    fn managed(id: &str, version: &str, asset: Asset) -> &'static Managed {
        leak(Managed {
            id: leak_str(id.to_owned()),
            version: leak_str(version.to_owned()),
            install: Install::Download(std::slice::from_ref(leak(asset))),
            args: &["--stdio"],
            license: "MIT",
        })
    }

    fn installer(root: &Path, node: &'static NodeRuntime) -> Installer {
        Installer::with(
            root.to_path_buf(),
            Downloader::with_policy(UrlPolicy::loopback_for_tests()).expect("client"),
            Some(here()),
            node,
        )
    }

    fn no_node() -> &'static NodeRuntime {
        leak(NodeRuntime {
            version: "0",
            assets: &[],
        })
    }

    fn program_name() -> &'static str {
        if cfg!(windows) {
            "fake-ls.exe"
        } else {
            "fake-ls"
        }
    }

    /// A tar.gz with a fake server program.
    fn server_archive() -> Vec<u8> {
        tar_gz(&[
            (
                &format!("fake/bin/{}", program_name()),
                0o755,
                b"#!/bin/sh\necho hi\n",
            ),
            ("fake/README", 0o644, b"readme"),
        ])
    }

    async fn serve(server: &MockServer, file: &str, data: Vec<u8>) {
        Mock::given(method("GET"))
            .and(path(format!("/{file}")))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(data))
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn installs_runs_and_uninstalls_a_server() {
        let server = MockServer::start().await;
        let data = server_archive();
        serve(&server, "fake.tar.gz", data.clone()).await;
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), no_node());
        let exec = format!("fake/bin/{}", program_name());
        let m = managed(
            "fake",
            "1.0.0",
            asset(&server, "fake.tar.gz", &data, Format::TarGz, &exec),
        );
        assert_eq!(inst.state("fake", "1.0.0"), InstalledState::default());
        assert!(inst.command(m).is_none());

        let steps = Arc::new(Mutex::new(Vec::new()));
        let sink = steps.clone();
        let version = inst
            .install(m, move |p| sink.lock().push(p))
            .await
            .expect("install");
        assert_eq!(version, "1.0.0");
        let steps = steps.lock();
        assert!(steps.iter().any(|p| p.step == LspInstallStep::Download));
        assert!(steps.iter().any(|p| p.step == LspInstallStep::Unpack));
        assert!((steps.last().expect("progress").fraction - 1.0).abs() < 1e-9);
        assert!(steps.windows(2).all(|w| w[0].fraction <= w[1].fraction));

        let cmd = inst.command(m).expect("installed");
        assert_eq!(cmd.program, dir.path().join("fake/1.0.0").join(&exec));
        assert_eq!(cmd.args, vec!["--stdio"]);
        assert_eq!(cmd.version, "1.0.0");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&cmd.program)
                .expect("meta")
                .permissions()
                .mode();
            assert_eq!(mode & 0o111, 0o111);
        }
        let state = inst.state("fake", "1.0.0");
        assert_eq!(state.version.as_deref(), Some("1.0.0"));
        assert!(state.disk > 0);
        // The download and the staging folder are gone.
        assert_eq!(disk_usage(&dir.path().join(".downloads")), 0);
        assert!(
            std::fs::read_dir(dir.path().join(".staging"))
                .expect("staging")
                .next()
                .is_none()
        );

        inst.uninstall("fake").expect("uninstall");
        assert!(!dir.path().join("fake").exists());
        assert!(inst.command(m).is_none());
        assert!(inst.uninstall("../x").is_err());
    }

    #[tokio::test]
    async fn a_wrong_hash_installs_nothing() {
        let server = MockServer::start().await;
        let data = server_archive();
        let mut evil = data.clone();
        let n = evil.len();
        evil[n / 2] ^= 0xff;
        serve(&server, "fake.tar.gz", evil).await;
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), no_node());
        let exec = format!("fake/bin/{}", program_name());
        let m = managed(
            "fake",
            "1.0.0",
            asset(&server, "fake.tar.gz", &data, Format::TarGz, &exec),
        );
        let err = inst.install(m, |_| {}).await.expect_err("mismatch");
        assert!(err.to_string().contains("SHA-256"), "{err}");
        assert!(!dir.path().join("fake").exists());
        assert!(inst.command(m).is_none());
        assert!(!inst.installing("fake"));
    }

    #[tokio::test]
    async fn unverified_entries_are_refused_without_a_request() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(500))
            .expect(0)
            .mount(&server)
            .await;
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), no_node());
        let mut a = asset(&server, "x.gz", b"x", Format::Gz, "x");
        a.sha256 = "TODO(verify)";
        let m = managed("unverified", "1", a);
        let err = inst.install(m, |_| {}).await.expect_err("refused");
        assert!(matches!(err, InstallError::Unsupported(_)), "{err:?}");
    }

    #[tokio::test]
    async fn cancel_keeps_the_partial_download_and_the_next_install_resumes() {
        let server = MockServer::start().await;
        let data = server_archive();
        let split = data.len() / 2;
        let ranged_hits = Arc::new(AtomicUsize::new(0));
        let hits = ranged_hits.clone();
        let full = data.clone();
        // A slow first response (cancelled), then a ranged one.
        Mock::given(method("GET"))
            .and(header("range", format!("bytes={split}-").as_str()))
            .respond_with(move |_: &Request| {
                hits.fetch_add(1, Ordering::SeqCst);
                ResponseTemplate::new(206)
                    .insert_header(
                        "content-range",
                        format!("bytes {split}-{}/{}", full.len() - 1, full.len()).as_str(),
                    )
                    .set_body_bytes(full[split..].to_vec())
            })
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_bytes(data.clone())
                    .set_delay(std::time::Duration::from_secs(30)),
            )
            .mount(&server)
            .await;
        let dir = tempfile::tempdir().expect("tmp");
        let inst = Arc::new(installer(dir.path(), no_node()));
        let exec = format!("fake/bin/{}", program_name());
        let m = managed(
            "slow",
            "2.0.0",
            asset(&server, "slow.tar.gz", &data, Format::TarGz, &exec),
        );
        let running = {
            let inst = inst.clone();
            tokio::spawn(async move { inst.install(m, |_| {}).await })
        };
        while !inst.installing("slow") {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(matches!(
            inst.install(m, |_| {}).await,
            Err(InstallError::Busy)
        ));
        inst.cancel("slow");
        let err = running.await.expect("join").expect_err("cancelled");
        assert!(matches!(err, InstallError::Cancelled), "{err:?}");
        assert!(!dir.path().join("slow").exists());

        // Half of the file is already there: the next install asks for the rest only.
        let download = dir.path().join(".downloads").join("slow-2.0.0-slow.tar.gz");
        std::fs::write(part_path(&download), &data[..split]).expect("seed part");
        inst.install(m, |_| {}).await.expect("resumed");
        assert_eq!(ranged_hits.load(Ordering::SeqCst), 1);
        assert!(inst.command(m).is_some());
    }

    #[tokio::test]
    async fn removing_waits_for_the_install_and_holds_off_new_ones() {
        let server = MockServer::start().await;
        let data = server_archive();
        Mock::given(method("GET"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_bytes(data.clone())
                    .set_delay(std::time::Duration::from_secs(30)),
            )
            .mount(&server)
            .await;
        let dir = tempfile::tempdir().expect("tmp");
        let inst = Arc::new(installer(dir.path(), no_node()));
        let exec = format!("fake/bin/{}", program_name());
        let m = managed(
            "held",
            "1.0.0",
            asset(&server, "held.tar.gz", &data, Format::TarGz, &exec),
        );
        let running = {
            let inst = inst.clone();
            tokio::spawn(async move { inst.install(m, |_| {}).await })
        };
        while !inst.installing("held") {
            tokio::task::yield_now().await;
        }
        // The install is cancelled and over once the hold is there.
        let hold = inst.hold(&["held"]).await;
        assert!(running.is_finished());
        let err = running.await.expect("join").expect_err("cancelled");
        assert!(matches!(err, InstallError::Cancelled), "{err:?}");
        assert!(!inst.installing("held"));
        assert!(matches!(
            inst.install(m, |_| {}).await,
            Err(InstallError::Busy)
        ));
        inst.uninstall("held").expect("uninstall");
        drop(hold);
        assert_eq!(inst.hold(&["held"]).await.ids, ["held"]);
    }

    #[tokio::test]
    async fn an_update_replaces_the_old_version_only_when_complete() {
        let server = MockServer::start().await;
        let data = server_archive();
        serve(&server, "v1.tar.gz", data.clone()).await;
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), no_node());
        let exec = format!("fake/bin/{}", program_name());
        let v1 = managed(
            "srv",
            "1.0.0",
            asset(&server, "v1.tar.gz", &data, Format::TarGz, &exec),
        );
        inst.install(v1, |_| {}).await.expect("v1");

        // Version 2 fails to unpack (no program in it): version 1 stays and keeps working.
        let broken = tar_gz(&[("other", 0o644, b"x")]);
        serve(&server, "v2.tar.gz", broken.clone()).await;
        let v2 = managed(
            "srv",
            "2.0.0",
            asset(&server, "v2.tar.gz", &broken, Format::TarGz, &exec),
        );
        inst.install(v2, |_| {}).await.expect_err("broken");
        let cmd = inst.command(v2).expect("the old version still runs");
        assert_eq!(cmd.version, "1.0.0");
        assert_eq!(inst.state("srv", "2.0.0").version.as_deref(), Some("1.0.0"));
        assert!(!dir.path().join("srv/2.0.0").exists());

        // A good version 2 replaces it.
        serve(&server, "v2b.tar.gz", data.clone()).await;
        let v2b = managed(
            "srv",
            "2.0.0",
            asset(&server, "v2b.tar.gz", &data, Format::TarGz, &exec),
        );
        inst.install(v2b, |_| {}).await.expect("v2");
        assert_eq!(inst.command(v2b).expect("v2").version, "2.0.0");
        assert!(!dir.path().join("srv/1.0.0").exists());
    }

    #[test]
    fn manifests_cannot_point_outside_the_folder() {
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), no_node());
        let v = dir.path().join("evil/1");
        std::fs::create_dir_all(&v).expect("mkdir");
        std::fs::write(dir.path().join("outside"), "x").expect("write");
        std::fs::write(
            v.join(MANIFEST),
            r#"{"exec":"../../outside","args":[],"node":false}"#,
        )
        .expect("write");
        let m = leak(Managed {
            id: "evil",
            version: "1",
            install: Install::Download(&[]),
            args: &[],
            license: "MIT",
        });
        assert!(inst.command(m).is_none());
    }

    #[test]
    fn npm_runs_with_a_clean_environment() {
        let env = npm_env(
            Path::new("/lsp/node/1/bin/node"),
            &NpmConfig {
                user: PathBuf::from("/lsp/.staging/x/.npmrc-user"),
                global: PathBuf::from("/lsp/.staging/x/.npmrc-global"),
            },
            Path::new("/lsp/.npm-cache"),
            Path::new("/lsp"),
        );
        let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        assert_eq!(get("npm_config_registry"), Some(NPM_REGISTRY));
        // Separate files: npm refuses to load one file as two configurations.
        assert_eq!(
            get("npm_config_userconfig"),
            Some("/lsp/.staging/x/.npmrc-user")
        );
        assert_eq!(
            get("npm_config_globalconfig"),
            Some("/lsp/.staging/x/.npmrc-global")
        );
        assert_eq!(get("npm_config_ignore_scripts"), Some("true"));
        assert!(get("PATH").expect("PATH").starts_with("/lsp/node/1/bin"));
        assert!(
            env.iter()
                .all(|(k, _)| k != "NODE_OPTIONS" && k != "npm_config_prefix")
        );
    }

    /// A Node.js "runtime" whose `node` is a shell script that plays `npm ci`: it records its
    /// arguments and environment and creates the server's entry script.
    #[cfg(unix)]
    #[tokio::test]
    async fn node_servers_install_with_the_managed_runtime() {
        let server = MockServer::start().await;
        let fake_node = b"#!/bin/sh\nprintf '%s\\n' \"$@\" > args.txt\nenv > env.txt\nmkdir -p node_modules/fake-ls\necho 'console.log(1)' > node_modules/fake-ls/server.js\n";
        let runtime = tar_gz(&[
            ("node-v9/bin/node", 0o755, fake_node),
            (
                "node-v9/lib/node_modules/npm/bin/npm-cli.js",
                0o644,
                b"// npm",
            ),
        ]);
        serve(&server, "node.tar.gz", runtime.clone()).await;
        let node = leak(NodeRuntime {
            version: "9.0.0",
            assets: std::slice::from_ref(leak(asset(
                &server,
                "node.tar.gz",
                &runtime,
                Format::TarGz,
                "node-v9/bin/node",
            ))),
        });
        let lock = r#"{"lockfileVersion":3,"packages":{"":{"dependencies":{"fake-ls":"1.0.0"}},"node_modules/fake-ls":{"version":"1.0.0","resolved":"https://registry.npmjs.org/fake-ls/-/fake-ls-1.0.0.tgz","integrity":"sha512-abc"}}}"#;
        let m = leak(Managed {
            id: "fake-node",
            version: "1.0.0",
            install: Install::Npm {
                package_json: r#"{"dependencies":{"fake-ls":"1.0.0"}}"#,
                lockfile: lock,
                script: "node_modules/fake-ls/server.js",
            },
            args: &["--stdio"],
            license: "MIT",
        });
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), node);
        let steps = Arc::new(Mutex::new(Vec::new()));
        let sink = steps.clone();
        inst.install(m, move |p| sink.lock().push(p.step))
            .await
            .expect("install");
        let steps = steps.lock().clone();
        assert_eq!(steps.first(), Some(&LspInstallStep::Runtime));
        assert_eq!(steps.last(), Some(&LspInstallStep::Packages));

        let cmd = inst.command(m).expect("installed");
        let node_program = dir.path().join("node/9.0.0/node-v9/bin/node");
        assert_eq!(cmd.program, node_program);
        let installed = dir.path().join("fake-node/1.0.0");
        assert_eq!(
            cmd.args,
            vec![
                installed
                    .join("node_modules/fake-ls/server.js")
                    .to_string_lossy()
                    .into_owned(),
                "--stdio".to_owned()
            ]
        );
        let args = std::fs::read_to_string(installed.join("args.txt")).expect("args");
        let args: Vec<&str> = args.lines().collect();
        assert!(args[0].ends_with("node-v9/lib/node_modules/npm/bin/npm-cli.js"));
        assert_eq!(args[1], "ci");
        for flag in ["--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev"] {
            assert!(args.contains(&flag), "{flag}");
        }
        assert!(args.contains(&"--registry=https://registry.npmjs.org/"));
        let env = std::fs::read_to_string(installed.join("env.txt")).expect("env");
        assert!(env.contains("npm_config_registry=https://registry.npmjs.org/"));
        assert!(env.contains(&format!(
            "npm_config_userconfig={}",
            dir.path().join(".staging/fake-node-1.0.0/.npmrc-user").display()
        )));
        assert!(!env.contains("CARGO"), "the environment is not inherited");
        assert!(installed.join("package-lock.json").is_file());
        assert!(!dir.path().join(".npm-cache").exists());

        // Without the runtime the server does not run; installing again fetches only it.
        inst.uninstall(NODE_ID).expect("remove runtime");
        assert!(inst.command(m).is_none());
        std::fs::remove_file(installed.join("args.txt")).expect("rm");
        inst.install(m, |_| {}).await.expect("runtime again");
        assert!(inst.command(m).is_some());
        assert!(
            !installed.join("args.txt").exists(),
            "npm ci did not run again"
        );

        inst.uninstall_all().expect("all");
        assert!(!dir.path().exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failing_npm_reports_its_error_and_leaves_nothing() {
        let server = MockServer::start().await;
        let fake_node = b"#!/bin/sh\necho 'npm error code E404' >&2\necho 'npm error 404 Not Found' >&2\nexit 1\n";
        let runtime = tar_gz(&[
            ("n/bin/node", 0o755, fake_node),
            ("n/lib/node_modules/npm/bin/npm-cli.js", 0o644, b""),
        ]);
        serve(&server, "node.tar.gz", runtime.clone()).await;
        let node = leak(NodeRuntime {
            version: "9.0.0",
            assets: std::slice::from_ref(leak(asset(
                &server,
                "node.tar.gz",
                &runtime,
                Format::TarGz,
                "n/bin/node",
            ))),
        });
        let m = leak(Managed {
            id: "fails",
            version: "1.0.0",
            install: Install::Npm {
                package_json: "{}",
                lockfile: r#"{"lockfileVersion":3,"packages":{"node_modules/a":{"resolved":"https://registry.npmjs.org/a/-/a-1.tgz","integrity":"sha512-x"}}}"#,
                script: "node_modules/a/x.js",
            },
            args: &[],
            license: "MIT",
        });
        let dir = tempfile::tempdir().expect("tmp");
        let inst = installer(dir.path(), node);
        let err = inst.install(m, |_| {}).await.expect_err("fails");
        assert!(err.to_string().contains("E404"), "{err}");
        assert!(!dir.path().join("fails").exists());
        assert!(!dir.path().join(".staging/fails-1.0.0").exists());
        // The runtime stays for the next attempt.
        assert!(inst.node_program().is_some());
    }
}
