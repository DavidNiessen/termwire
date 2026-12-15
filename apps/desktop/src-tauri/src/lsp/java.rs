// SPDX-License-Identifier: GPL-3.0-or-later
//! The Java runtime of language servers that run on the user's Java (Eclipse JDT).
//!
//! Such a server is started by a wrapper (`jdtls`) that runs `$JAVA_HOME/bin/java`, else the
//! `java` on the `PATH`. Homebrew's wrapper brings its own JDK but lets `JAVA_HOME` win, and
//! Termwire starts servers with the environment of the user's shell, where `JAVA_HOME` often
//! names the JDK of the user's projects (SDKMAN, jenv, `java_home -v 21`). When that Java is
//! older than the server needs, the server stops at once with nothing more telling than "An
//! error has occurred. See the log file" (the platform's bundles do not resolve) or a Python
//! traceback.
//!
//! So before such a server starts, Termwire reads which Java version its bundles require
//! (their manifests: `Bundle-RequiredExecutionEnvironment` and the `osgi.ee` capability), sees
//! which Java the wrapper would use, and when that one is too old (or not known), starts the
//! server with the newest JDK installed in the usual places that is new enough (`JAVA_HOME`
//! and `PATH` set for the server only). When there is none, starting fails with a message that
//! says which Java is needed and which one was found.
//!
//! A JDK's version comes from its `release` file; nothing is run.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use parking_lot::Mutex;

/// Servers that run on the user's Java, by id.
pub const SERVERS: &[&str] = &["jdtls"];

/// The oldest Java the Eclipse JDT wrapper accepts, for an install whose bundles can't be read.
const FLOOR: u32 = 21;
/// At most this many bundles are looked at.
const MAX_BUNDLES: usize = 2000;
/// Largest manifest read.
const MAX_MANIFEST: u64 = 1024 * 1024;

/// A JDK (or JRE) on this device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Jdk {
    /// Its home folder (with `bin/java` and `release`).
    pub home: PathBuf,
    /// Its feature version (`25` for 25.0.1, `8` for 1.8.0_292).
    pub version: u32,
}

/// The Java a server would run on, as far as it is known.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Current {
    /// `JAVA_HOME` names this JDK.
    JavaHome(Jdk),
    /// The `java` on the `PATH` belongs to this JDK.
    Path(Jdk),
    /// Not known: no `JAVA_HOME`, and a `java` whose JDK can't be told (macOS' `/usr/bin/java`
    /// launcher) or none.
    Unknown,
}

impl Current {
    fn jdk(&self) -> Option<&Jdk> {
        match self {
            Self::JavaHome(j) | Self::Path(j) => Some(j),
            Self::Unknown => None,
        }
    }
}

/// What starting the server takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    /// The Java it would use is new enough (or nothing better is known): start it as it is.
    Keep,
    /// Start it with this JDK instead.
    Use(Jdk),
}

/// No Java new enough to run the server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TooOld {
    pub needs: u32,
    pub current: Current,
}

impl TooOld {
    /// What the user is told.
    pub fn message(&self, server: &str) -> String {
        let found = match &self.current {
            Current::JavaHome(j) => {
                format!("JAVA_HOME ({}) is Java {}", j.home.display(), j.version)
            }
            Current::Path(j) => format!(
                "the java on the PATH ({}) is Java {}",
                j.home.display(),
                j.version
            ),
            Current::Unknown => "no Java was found".to_owned(),
        };
        format!(
            "{server} needs Java {needs} or newer, but {found} and no Java {needs} or newer is \
             installed. Install a JDK {needs} or newer (for example `brew install openjdk`, \
             SDKMAN or adoptium.net) and start the server again.",
            needs = self.needs,
        )
    }
}

/// Decides which Java the server starts with: `needs` is the version it requires, `current`
/// the Java it would use, `installed` the JDKs found on this device.
pub fn plan(needs: u32, current: &Current, installed: &[Jdk]) -> Result<Plan, TooOld> {
    if current.jdk().is_some_and(|j| j.version >= needs) {
        return Ok(Plan::Keep);
    }
    // The newest that is new enough (the first of equals: the order of `installed`).
    let best = installed
        .iter()
        .filter(|j| j.version >= needs)
        .fold(None::<&Jdk>, |best, j| match best {
            Some(b) if b.version >= j.version => Some(b),
            _ => Some(j),
        });
    match (best, current) {
        (Some(j), _) => Ok(Plan::Use(j.clone())),
        // Nothing to say against it: the wrapper may well find one (macOS' launcher does).
        (None, Current::Unknown) => Ok(Plan::Keep),
        (None, _) => Err(TooOld {
            needs,
            current: current.clone(),
        }),
    }
}

/// The feature version in a JDK's `release` file (`JAVA_VERSION="25.0.1"`).
pub fn release_version(release: &str) -> Option<u32> {
    let value = release.lines().find_map(|l| {
        l.trim()
            .strip_prefix("JAVA_VERSION=")
            .map(|v| v.trim().trim_matches('"'))
    })?;
    feature_version(value)
}

/// `25` for `25.0.1`, `25`, `25-ea`; `8` for `1.8.0_292`.
fn feature_version(v: &str) -> Option<u32> {
    let mut parts = v.split(|c: char| !c.is_ascii_digit());
    let first: u32 = parts.next()?.parse().ok()?;
    if first == 1 {
        return parts.next()?.parse().ok();
    }
    Some(first)
}

/// The Java version a bundle's manifest requires, if it says: the oldest of its
/// `Bundle-RequiredExecutionEnvironment` (any of them will do), and the version of its
/// `osgi.ee` capability, whichever is higher.
pub fn manifest_requirement(manifest: &str) -> Option<u32> {
    // Headers are folded: a line starting with a space continues the one before.
    let mut headers: Vec<String> = Vec::new();
    for line in manifest.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(rest) = line.strip_prefix(' ') {
            if let Some(last) = headers.last_mut() {
                last.push_str(rest);
            }
        } else {
            headers.push(line.to_owned());
        }
    }
    let header = |name: &str| {
        headers.iter().find_map(|h| {
            let (k, v) = h.split_once(':')?;
            k.trim()
                .eq_ignore_ascii_case(name)
                .then(|| v.trim().to_owned())
        })
    };
    let bree = header("Bundle-RequiredExecutionEnvironment").and_then(|v| {
        v.split(',')
            .filter_map(|e| {
                let e = e.trim();
                let version = e
                    .strip_prefix("JavaSE-")
                    .or_else(|| e.strip_prefix("J2SE-"))?;
                feature_version(version)
            })
            .min()
    });
    let capability = header("Require-Capability").and_then(|v| {
        // `osgi.ee;filter:="(&(osgi.ee=JavaSE)(version=25))"`, among other capabilities.
        let at = v.find("osgi.ee=JavaSE")?;
        let rest = &v[at..];
        let start = rest.find("(version=")? + "(version=".len();
        let end = rest[start..].find(')')? + start;
        feature_version(&rest[start..end])
    });
    bree.into_iter().chain(capability).max()
}

/// The folder with the bundles of an Eclipse JDT install whose wrapper is `program`: the
/// install's own `bin/jdtls`, or Homebrew's script in front of it (`…/bin/jdtls` running
/// `…/libexec/bin/jdtls`).
pub fn plugins_dir(program: &Path) -> Option<PathBuf> {
    let program = dunce::canonicalize(program).ok()?;
    let top = program.parent()?.parent()?;
    [top.join("plugins"), top.join("libexec").join("plugins")]
        .into_iter()
        .find(|p| p.is_dir())
}

/// The Java version the bundles in `plugins` require (the highest any of them does).
fn bundles_requirement(plugins: &Path) -> Option<u32> {
    let mut needs = None::<u32>;
    for entry in std::fs::read_dir(plugins).ok()?.flatten().take(MAX_BUNDLES) {
        let path = entry.path();
        let manifest = if path.is_dir() {
            read_limited(std::fs::File::open(path.join("META-INF/MANIFEST.MF")).ok())
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("jar"))
        {
            jar_manifest(&path)
        } else {
            None
        };
        if let Some(v) = manifest.as_deref().and_then(manifest_requirement) {
            needs = Some(needs.map_or(v, |n| n.max(v)));
        }
    }
    needs
}

fn read_limited(r: Option<impl Read>) -> Option<String> {
    let mut text = String::new();
    r?.take(MAX_MANIFEST).read_to_string(&mut text).ok()?;
    Some(text)
}

fn jar_manifest(jar: &Path) -> Option<String> {
    let file = std::fs::File::open(jar).ok()?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file)).ok()?;
    let entry = zip.by_name("META-INF/MANIFEST.MF").ok()?;
    read_limited(Some(entry))
}

/// The Java version the server started by `program` requires: read from its bundles (kept
/// while the folder is unchanged), at least [`FLOOR`].
pub fn required(program: &Path) -> u32 {
    type Seen = (PathBuf, Option<SystemTime>, Option<u32>);
    static CACHE: Mutex<Option<Seen>> = Mutex::new(None);
    let Some(plugins) = plugins_dir(program) else {
        return FLOOR;
    };
    let modified = std::fs::metadata(&plugins).and_then(|m| m.modified()).ok();
    if let Some((p, m, v)) = CACHE.lock().as_ref()
        && *p == plugins
        && *m == modified
    {
        return v.map_or(FLOOR, |v| v.max(FLOOR));
    }
    let found = bundles_requirement(&plugins);
    *CACHE.lock() = Some((plugins, modified, found));
    found.map_or(FLOOR, |v| v.max(FLOOR))
}

/// The JDK whose home is `home` (or, for a macOS bundle, `home/Contents/Home`).
pub fn jdk_at(home: &Path) -> Option<Jdk> {
    for home in [home.to_path_buf(), home.join("Contents").join("Home")] {
        let java = home
            .join("bin")
            .join(if cfg!(windows) { "java.exe" } else { "java" });
        if !java.is_file() {
            continue;
        }
        let Some(version) = std::fs::read_to_string(home.join("release"))
            .ok()
            .as_deref()
            .and_then(release_version)
        else {
            continue;
        };
        return Some(Jdk { home, version });
    }
    None
}

/// The Java a wrapper would use, with `var` giving the variables of its environment (see
/// [`Current`]).
pub fn current(var: impl Fn(&str) -> Option<String>) -> Current {
    if let Some(home) = var("JAVA_HOME").filter(|h| !h.trim().is_empty())
        && let Some(jdk) = jdk_at(Path::new(home.trim()))
    {
        return Current::JavaHome(jdk);
    }
    let java = if cfg!(windows) { "java.exe" } else { "java" };
    let found = var("PATH").and_then(|p| {
        std::env::split_paths(&p)
            .map(|d| d.join(java))
            .find(|p| p.is_file())
    });
    found
        .and_then(|j| dunce::canonicalize(j).ok())
        .and_then(|j| jdk_at(j.parent()?.parent()?))
        .map_or(Current::Unknown, Current::Path)
}

/// Folders that hold JDKs, one per subfolder, where installers and version managers put them.
fn jdk_parents(home: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        out.push("/Library/Java/JavaVirtualMachines".into());
    } else if cfg!(windows) {
        for base in [
            std::env::var_os("ProgramFiles"),
            std::env::var_os("ProgramW6432"),
        ]
        .into_iter()
        .flatten()
        {
            let base = PathBuf::from(base);
            for vendor in [
                "Java",
                "Eclipse Adoptium",
                "Microsoft",
                "Zulu",
                "Amazon Corretto",
                "BellSoft",
                "Semeru",
                "OpenJDK",
            ] {
                out.push(base.join(vendor));
            }
        }
    } else {
        out.extend(["/usr/lib/jvm", "/usr/java", "/opt/java", "/opt/jdk"].map(PathBuf::from));
    }
    if let Some(home) = home {
        for rel in [
            "Library/Java/JavaVirtualMachines",
            ".jdks",
            ".sdkman/candidates/java",
            ".asdf/installs/java",
            ".local/share/mise/installs/java",
            ".gradle/jdks",
        ] {
            out.push(home.join(rel));
        }
    }
    out
}

/// Homebrew's JDKs (`openjdk`, `openjdk@21`…), which are not in Java's own folders.
fn homebrew_jdks() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for opt in [
        "/opt/homebrew/opt",
        "/usr/local/opt",
        "/home/linuxbrew/.linuxbrew/opt",
    ] {
        let Ok(entries) = std::fs::read_dir(opt) else {
            continue;
        };
        for e in entries.flatten() {
            if !e.file_name().to_string_lossy().starts_with("openjdk") {
                continue;
            }
            let p = e.path();
            out.push(p.join("libexec/openjdk.jdk/Contents/Home"));
            out.push(p.join("libexec"));
        }
    }
    out
}

/// The JDKs installed in the usual places, in a stable order.
pub fn installed() -> Vec<Jdk> {
    let mut homes = homebrew_jdks();
    for parent in jdk_parents(dirs::home_dir().as_deref()) {
        let Ok(entries) = std::fs::read_dir(&parent) else {
            continue;
        };
        let mut subs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        subs.sort();
        homes.extend(subs);
    }
    let mut out: Vec<Jdk> = Vec::new();
    for home in homes {
        if let Some(jdk) = jdk_at(&home) {
            // `current` links (SDKMAN) and aliases (`/usr/lib/jvm/default-java`) once.
            let real = dunce::canonicalize(&jdk.home).unwrap_or_else(|_| jdk.home.clone());
            if !out
                .iter()
                .any(|j| dunce::canonicalize(&j.home).unwrap_or_else(|_| j.home.clone()) == real)
            {
                out.push(jdk);
            }
        }
    }
    out
}

/// `env` with JDK `jdk` as the server's Java: `JAVA_HOME` set and its `bin` first on `PATH`.
pub fn with_jdk(env: &mut Vec<(String, String)>, jdk: &Jdk) {
    let path = env
        .iter()
        .find(|(k, _)| k == "PATH")
        .map(|(_, v)| v.clone())
        .or_else(|| std::env::var("PATH").ok())
        .unwrap_or_default();
    let mut dirs = vec![jdk.home.join("bin")];
    dirs.extend(std::env::split_paths(&path));
    let path = std::env::join_paths(dirs)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or(path);
    env.retain(|(k, _)| k != "JAVA_HOME" && k != "PATH");
    env.push((
        "JAVA_HOME".to_owned(),
        jdk.home.to_string_lossy().into_owned(),
    ));
    env.push(("PATH".to_owned(), path));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jdk(home: &str, version: u32) -> Jdk {
        Jdk {
            home: home.into(),
            version,
        }
    }

    #[test]
    fn reads_versions_of_release_files() {
        assert_eq!(
            release_version("IMPLEMENTOR=\"Eclipse Adoptium\"\nJAVA_VERSION=\"25.0.1\"\n"),
            Some(25)
        );
        assert_eq!(release_version("JAVA_VERSION=\"1.8.0_292\""), Some(8));
        assert_eq!(release_version("JAVA_VERSION=\"26-ea\""), Some(26));
        assert_eq!(release_version("JAVA_VERSION=\"21\""), Some(21));
        assert_eq!(release_version("JAVA_RUNTIME_VERSION=\"21+35\""), None);
        assert_eq!(release_version(""), None);
    }

    #[test]
    fn reads_what_a_bundle_requires() {
        // Folded at 72 characters, as manifests are.
        let capability = "Manifest-Version: 1.0\r\nRequire-Capability: osgi.ee;filter:=\"(&(osgi.e\r\n e=JavaSE)(version=25))\"\r\nBundle-SymbolicName: org.eclipse.core.filesystem\r\n";
        assert_eq!(manifest_requirement(capability), Some(25));
        let bree = "Bundle-RequiredExecutionEnvironment: JavaSE-25\nAutomatic-Module-Name: x\n";
        assert_eq!(manifest_requirement(bree), Some(25));
        // Any of the listed ones will do.
        let several = "Bundle-RequiredExecutionEnvironment: JavaSE-17, JavaSE-21\n";
        assert_eq!(manifest_requirement(several), Some(17));
        assert_eq!(
            manifest_requirement("Bundle-RequiredExecutionEnvironment: J2SE-1.5\n"),
            Some(5)
        );
        // The higher of both.
        let both = "Bundle-RequiredExecutionEnvironment: JavaSE-17\nRequire-Capability: osgi.service;x, osgi.ee;filter:=\"(&(osgi.ee=JavaSE)(version=21))\"\n";
        assert_eq!(manifest_requirement(both), Some(21));
        assert_eq!(manifest_requirement("Bundle-Name: none\n"), None);
    }

    #[test]
    fn keeps_a_java_that_is_new_enough() {
        let current = Current::JavaHome(jdk("/jdk/25", 25));
        assert_eq!(plan(25, &current, &[jdk("/jdk/26", 26)]), Ok(Plan::Keep));
    }

    #[test]
    fn picks_the_newest_jdk_that_is_new_enough_over_an_old_java_home() {
        let current = Current::JavaHome(jdk("/jdk/21", 21));
        let installed = [
            jdk("/jdk/17", 17),
            jdk("/jdk/25", 25),
            jdk("/jdk/21", 21),
            jdk("/jdk/26", 26),
        ];
        assert_eq!(
            plan(25, &current, &installed),
            Ok(Plan::Use(jdk("/jdk/26", 26)))
        );
        // Or when which Java it would use is not known.
        assert_eq!(
            plan(25, &Current::Unknown, &installed),
            Ok(Plan::Use(jdk("/jdk/26", 26)))
        );
    }

    #[test]
    fn says_which_java_is_needed_when_none_is_installed() {
        let current = Current::JavaHome(jdk("/jdk/21", 21));
        let err = plan(25, &current, &[jdk("/jdk/21", 21)]).expect_err("too old");
        assert_eq!(err.needs, 25);
        let msg = err.message("Eclipse JDT");
        assert!(msg.contains("needs Java 25 or newer"), "{msg}");
        assert!(msg.contains("JAVA_HOME (/jdk/21) is Java 21"), "{msg}");
        // Nothing known against it: it starts as it is.
        assert_eq!(plan(25, &Current::Unknown, &[]), Ok(Plan::Keep));
    }

    #[test]
    fn sets_java_home_and_path_for_the_server() {
        let mut env = vec![
            ("JAVA_HOME".to_owned(), "/jdk/21".to_owned()),
            ("PATH".to_owned(), "/usr/bin".to_owned()),
            ("HOME".to_owned(), "/home/u".to_owned()),
        ];
        with_jdk(&mut env, &jdk("/jdk/25", 25));
        let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        assert_eq!(get("JAVA_HOME").as_deref(), Some("/jdk/25"));
        let path = get("PATH").expect("path");
        let dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(dirs[0], Path::new("/jdk/25").join("bin"));
        assert_eq!(dirs[1], Path::new("/usr/bin"));
        assert_eq!(get("HOME").as_deref(), Some("/home/u"));
        assert_eq!(env.iter().filter(|(k, _)| k == "JAVA_HOME").count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn finds_jdks_and_what_an_install_requires_on_disk() -> std::io::Result<()> {
        use std::io::Write;
        let dir = tempfile::tempdir()?;
        let make_jdk = |name: &str, version: &str| -> std::io::Result<PathBuf> {
            let home = dir.path().join(name);
            std::fs::create_dir_all(home.join("bin"))?;
            std::fs::write(home.join("bin/java"), b"")?;
            std::fs::write(
                home.join("release"),
                format!("JAVA_VERSION=\"{version}\"\n"),
            )?;
            Ok(home)
        };
        let old = make_jdk("jdk-21", "21.0.5")?;
        assert_eq!(
            jdk_at(&old),
            Some(Jdk {
                home: old.clone(),
                version: 21
            })
        );
        assert_eq!(jdk_at(dir.path()), None);
        // JAVA_HOME wins over the PATH; without it, the java on the PATH tells its JDK.
        let new = make_jdk("jdk-25", "25.0.1")?;
        let vars = |java_home: Option<&Path>, path: &Path| {
            let (java_home, path) = (
                java_home.map(|p| p.to_string_lossy().into_owned()),
                path.to_string_lossy().into_owned(),
            );
            move |k: &str| match k {
                "JAVA_HOME" => java_home.clone(),
                "PATH" => Some(path.clone()),
                _ => None,
            }
        };
        let new_bin = new.join("bin");
        assert!(
            matches!(current(vars(Some(&old), &new_bin)), Current::JavaHome(j) if j.version == 21)
        );
        assert!(matches!(current(vars(None, &new_bin)), Current::Path(j) if j.version == 25));
        // A JAVA_HOME that is no JDK is passed over.
        assert!(
            matches!(current(vars(Some(dir.path()), &new_bin)), Current::Path(j) if j.version == 25)
        );
        assert_eq!(
            current(vars(None, Path::new("/nonexistent"))),
            Current::Unknown
        );

        // Homebrew's layout: bin/jdtls in front of libexec/{bin,plugins}.
        let keg = dir.path().join("Cellar/jdtls/1.64.0");
        std::fs::create_dir_all(keg.join("bin"))?;
        std::fs::create_dir_all(keg.join("libexec/plugins/folder.bundle/META-INF"))?;
        std::fs::write(keg.join("bin/jdtls"), b"#!/bin/sh\n")?;
        let plugins = keg.join("libexec/plugins");
        // As found from the wrapper's real path (macOS' temporary folder is behind a link).
        assert_eq!(
            plugins_dir(&keg.join("bin/jdtls")),
            Some(dunce::canonicalize(&plugins)?)
        );
        let jar = |name: &str, manifest: &str| -> std::io::Result<()> {
            let file = std::fs::File::create(plugins.join(name))?;
            let mut w = zip::ZipWriter::new(file);
            w.start_file(
                "META-INF/MANIFEST.MF",
                zip::write::SimpleFileOptions::default(),
            )
            .map_err(std::io::Error::other)?;
            w.write_all(manifest.as_bytes())?;
            w.finish().map_err(std::io::Error::other)?;
            Ok(())
        };
        jar(
            "a_1.0.jar",
            "Bundle-RequiredExecutionEnvironment: JavaSE-17\n",
        )?;
        jar(
            "b_1.0.jar",
            "Require-Capability: osgi.ee;filter:=\"(&(osgi.ee=JavaSE)(version=25))\"\n",
        )?;
        std::fs::write(
            plugins.join("folder.bundle/META-INF/MANIFEST.MF"),
            "Bundle-RequiredExecutionEnvironment: JavaSE-11\n",
        )?;
        std::fs::write(plugins.join("notes.txt"), "JavaSE-99")?;
        assert_eq!(bundles_requirement(&plugins), Some(25));
        assert_eq!(required(&keg.join("bin/jdtls")), 25);
        // An install that can't be read: the wrapper's own minimum.
        assert_eq!(required(&dir.path().join("jdk-21/bin/java")), FLOOR);
        Ok(())
    }
}
