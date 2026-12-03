// SPDX-License-Identifier: GPL-3.0-or-later
//! Unpacking a verified download into an (empty) install folder.
//!
//! * Entry names are checked like the archive viewer does ([`safe_parts`]): no absolute paths,
//!   no `..`, no drive letters, no control characters (and no names Windows reserves, there).
//! * Symbolic and hard links are skipped, never created, so nothing written later can be
//!   redirected outside the folder; devices, FIFOs and the like are skipped too.
//! * The number of entries, each file's size and the total size are capped by what is actually
//!   written, not by what the archive claims.
//! * Files keep their executable bit on Unix (everything else is `0o644`), and the server's
//!   program is always made executable.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use verified_download::CancellationToken;

use super::catalog::Format;
use crate::commands::archive_read::safe_parts;

/// Caps on what one download may unpack to.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub entries: usize,
    pub file: u64,
    pub total: u64,
}

impl Limits {
    /// Generous for language servers (clangd unpacks to ~400 MB, Node.js to ~6000 files).
    pub const DEFAULT: Self = Self {
        entries: 50_000,
        file: 1 << 30,
        total: 3 << 30,
    };
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

fn cancelled() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "cancelled")
}

/// Running totals while unpacking.
struct Budget {
    limits: Limits,
    entries: usize,
    total: u64,
}

impl Budget {
    fn new(limits: Limits) -> Self {
        Self {
            limits,
            entries: 0,
            total: 0,
        }
    }

    fn entry(&mut self) -> io::Result<()> {
        self.entries += 1;
        if self.entries > self.limits.entries {
            return Err(invalid("the download has too many files"));
        }
        Ok(())
    }

    /// Copies `from` to `to`, counting the bytes against the limits.
    fn copy(&mut self, from: &mut impl Read, to: &mut impl Write) -> io::Result<()> {
        let mut buf = vec![0u8; 256 * 1024];
        let mut file = 0u64;
        loop {
            let n = match from.read(&mut buf) {
                Ok(0) => return Ok(()),
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            file += n as u64;
            self.total += n as u64;
            if file > self.limits.file {
                return Err(invalid("a file in the download is too large"));
            }
            if self.total > self.limits.total {
                return Err(invalid("the download unpacks to too much data"));
            }
            to.write_all(&buf[..n])?;
        }
    }
}

/// The path of entry `name` below `dest`, or an error if it would leave `dest`. `None` for the
/// folder itself (`./`).
fn target(dest: &Path, name: &str) -> io::Result<Option<PathBuf>> {
    let parts = safe_parts(name, cfg!(windows))
        .ok_or_else(|| invalid(format!("refusing the entry {name:?}: it leaves the folder")))?;
    if parts.is_empty() {
        return Ok(None);
    }
    let mut path = dest.to_path_buf();
    path.extend(parts);
    Ok(Some(path))
}

/// Writes one file (creating its folders), with the executable bit when `executable`.
fn write_file(
    path: &Path,
    executable: bool,
    from: &mut impl Read,
    budget: &mut Budget,
) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut out = File::create(path)?;
    budget.copy(from, &mut out)?;
    out.flush()?;
    drop(out);
    set_mode(path, executable)
}

#[cfg(unix)]
fn set_mode(path: &Path, executable: bool) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mode = if executable { 0o755 } else { 0o644 };
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
#[allow(clippy::unnecessary_wraps)]
fn set_mode(_path: &Path, _executable: bool) -> io::Result<()> {
    Ok(())
}

/// Makes `path` executable (Unix).
pub fn make_executable(path: &Path) -> io::Result<()> {
    set_mode(path, true)
}

/// Unpacks `archive` (of `format`) into `dest`, which must exist. For [`Format::Gz`] and
/// [`Format::Binary`] the program is written to `dest/<exec>`.
pub fn unpack(
    format: Format,
    archive: &Path,
    dest: &Path,
    exec: &str,
    limits: Limits,
    cancel: &CancellationToken,
) -> io::Result<()> {
    let mut budget = Budget::new(limits);
    let file = File::open(archive)?;
    match format {
        Format::Binary | Format::Gz => {
            let path = target(dest, exec)?.ok_or_else(|| invalid("no program name"))?;
            budget.entry()?;
            if format == Format::Gz {
                let mut gz = flate2::read::GzDecoder::new(file);
                write_file(&path, true, &mut gz, &mut budget)?;
            } else {
                write_file(&path, true, &mut io::BufReader::new(file), &mut budget)?;
            }
        }
        Format::TarGz => {
            let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(io::BufReader::new(file)));
            for entry in tar.entries()? {
                if cancel.is_cancelled() {
                    return Err(cancelled());
                }
                let mut entry = entry?;
                budget.entry()?;
                let name = String::from_utf8(entry.path_bytes().into_owned())
                    .map_err(|_| invalid("an entry name is not UTF-8"))?;
                let Some(path) = target(dest, &name)? else {
                    continue;
                };
                let kind = entry.header().entry_type();
                if kind.is_dir() {
                    fs::create_dir_all(&path)?;
                } else if kind.is_file() {
                    let executable = entry.header().mode().is_ok_and(|m| m & 0o111 != 0);
                    write_file(&path, executable, &mut entry, &mut budget)?;
                } else {
                    // Links, devices, FIFOs and metadata entries are not needed to run a server.
                    tracing::debug!(entry = %name, ?kind, "skipping a tar entry");
                }
            }
        }
        Format::Zip => {
            let mut zip = zip::ZipArchive::new(io::BufReader::new(file))
                .map_err(|e| invalid(format!("not a zip archive: {e}")))?;
            for i in 0..zip.len() {
                if cancel.is_cancelled() {
                    return Err(cancelled());
                }
                let mut entry = zip
                    .by_index(i)
                    .map_err(|e| invalid(format!("a zip entry cannot be read: {e}")))?;
                budget.entry()?;
                let name = entry
                    .name()
                    .map_err(|_| invalid("an entry name cannot be decoded"))?
                    .into_owned();
                let Some(path) = target(dest, &name)? else {
                    continue;
                };
                if entry.is_symlink() {
                    tracing::debug!(entry = %name, "skipping a symbolic link");
                } else if entry.is_dir() {
                    fs::create_dir_all(&path)?;
                } else {
                    let executable = entry.unix_mode().is_some_and(|m| m & 0o111 != 0);
                    write_file(&path, executable, &mut entry, &mut budget)?;
                }
            }
        }
    }
    let program = target(dest, exec)?.ok_or_else(|| invalid("no program name"))?;
    if !program.is_file() {
        return Err(invalid(format!("the download has no {exec}")));
    }
    make_executable(&program)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A tar.gz with the given `(name, mode, data)` regular files, written raw so that unsafe
    /// names reach the archive (the `tar` builder refuses them).
    pub(crate) fn tar_gz(files: &[(&str, u32, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let gz = flate2::write::GzEncoder::new(&mut out, flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            for (name, mode, data) in files {
                let mut h = tar::Header::new_gnu();
                h.as_gnu_mut().expect("gnu").name[..name.len()].copy_from_slice(name.as_bytes());
                h.set_size(data.len() as u64);
                h.set_mode(*mode);
                h.set_entry_type(tar::EntryType::Regular);
                h.set_cksum();
                b.append(&h, *data).expect("append");
            }
            b.into_inner().expect("finish").finish().expect("gzip");
        }
        out
    }

    fn tar_gz_with_symlink(link: &str, to: &str, then: &str) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let gz = flate2::write::GzEncoder::new(&mut out, flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            let mut h = tar::Header::new_gnu();
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_size(0);
            h.set_mode(0o777);
            b.append_link(&mut h, link, to).expect("link");
            let mut f = tar::Header::new_gnu();
            f.set_size(4);
            f.set_mode(0o644);
            f.set_entry_type(tar::EntryType::Regular);
            b.append_data(&mut f, then, &b"evil"[..]).expect("file");
            b.into_inner().expect("finish").finish().expect("gzip");
        }
        out
    }

    pub(crate) fn zip(files: &[(&str, u32, &[u8])]) -> Vec<u8> {
        let mut out = io::Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut out);
            for (name, mode, data) in files {
                let opts = zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated)
                    .unix_permissions(*mode);
                w.start_file(*name, opts).expect("start");
                w.write_all(data).expect("write");
            }
            w.finish().expect("finish");
        }
        out.into_inner()
    }

    fn unpack_bytes(
        format: Format,
        bytes: &[u8],
        exec: &str,
        limits: Limits,
    ) -> (tempfile::TempDir, io::Result<()>) {
        let dir = tempfile::tempdir().expect("tmp");
        let archive = dir.path().join("download");
        fs::write(&archive, bytes).expect("write");
        let dest = dir.path().join("out");
        fs::create_dir(&dest).expect("mkdir");
        let r = unpack(
            format,
            &archive,
            &dest,
            exec,
            limits,
            &CancellationToken::new(),
        );
        (dir, r)
    }

    #[test]
    fn unpacks_tar_gz_with_modes() {
        let bytes = tar_gz(&[
            ("pkg/bin/server", 0o755, b"#!/bin/sh\n"),
            ("pkg/share/data.txt", 0o600, b"data"),
        ]);
        let (dir, r) = unpack_bytes(Format::TarGz, &bytes, "pkg/bin/server", Limits::DEFAULT);
        r.expect("unpack");
        let out = dir.path().join("out");
        assert_eq!(
            fs::read(out.join("pkg/share/data.txt")).expect("read"),
            b"data"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &str| {
                fs::metadata(out.join(p))
                    .expect("meta")
                    .permissions()
                    .mode()
                    & 0o777
            };
            assert_eq!(mode("pkg/bin/server"), 0o755);
            assert_eq!(mode("pkg/share/data.txt"), 0o644);
        }
    }

    #[test]
    fn unpacks_zip_and_gz_and_binaries() {
        let bytes = zip(&[("dir/", 0o755, b""), ("dir/server.exe", 0o644, b"MZ")]);
        let (dir, r) = unpack_bytes(Format::Zip, &bytes, "dir/server.exe", Limits::DEFAULT);
        r.expect("zip");
        assert_eq!(
            fs::read(dir.path().join("out/dir/server.exe")).expect("read"),
            b"MZ"
        );

        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(b"\x7fELF").expect("gz");
        let (dir, r) = unpack_bytes(
            Format::Gz,
            &gz.finish().expect("gz"),
            "server",
            Limits::DEFAULT,
        );
        r.expect("gz");
        assert_eq!(
            fs::read(dir.path().join("out/server")).expect("read"),
            b"\x7fELF"
        );

        let (dir, r) = unpack_bytes(Format::Binary, b"\x7fELF", "server", Limits::DEFAULT);
        r.expect("binary");
        assert_eq!(
            fs::read(dir.path().join("out/server")).expect("read"),
            b"\x7fELF"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.path().join("out/server"))
                .expect("meta")
                .permissions()
                .mode();
            assert_eq!(mode & 0o111, 0o111, "the program is executable");
        }
    }

    #[test]
    fn traversal_is_rejected() {
        for name in ["../evil", "a/../../evil", "/abs/evil"] {
            let bytes = tar_gz(&[(name, 0o644, b"x"), ("server", 0o755, b"x")]);
            let (dir, r) = unpack_bytes(Format::TarGz, &bytes, "server", Limits::DEFAULT);
            assert!(r.is_err(), "tar {name} must be rejected");
            assert!(!dir.path().join("evil").exists());
        }
        for name in ["../evil", "a/../../evil", "C:/evil", "/abs/evil"] {
            let bytes = zip(&[(name, 0o644, b"x"), ("server", 0o755, b"x")]);
            let (dir, r) = unpack_bytes(Format::Zip, &bytes, "server", Limits::DEFAULT);
            assert!(r.is_err(), "zip {name} must be rejected");
            assert!(!dir.path().join("evil").exists());
        }
        let (_dir, r) = unpack_bytes(Format::Binary, b"x", "../server", Limits::DEFAULT);
        assert!(r.is_err(), "the program must stay inside the folder");
    }

    #[test]
    fn symlinks_are_not_created_or_followed() {
        let dir = tempfile::tempdir().expect("tmp");
        let outside = dir.path().join("outside");
        fs::create_dir(&outside).expect("mkdir");
        let bytes = tar_gz_with_symlink("link", &outside.to_string_lossy(), "link/server");
        let archive = dir.path().join("a.tar.gz");
        fs::write(&archive, bytes).expect("write");
        let dest = dir.path().join("out");
        fs::create_dir(&dest).expect("mkdir");
        unpack(
            Format::TarGz,
            &archive,
            &dest,
            "link/server",
            Limits::DEFAULT,
            &CancellationToken::new(),
        )
        .expect("unpack");
        assert!(
            !outside.join("server").exists(),
            "nothing written through a link"
        );
        assert!(
            fs::symlink_metadata(dest.join("link"))
                .expect("meta")
                .is_dir()
        );
        assert!(dest.join("link/server").is_file());
    }

    #[test]
    fn limits_count_what_is_written() {
        let big = vec![7u8; 10_000];
        let small = Limits {
            entries: 10,
            file: 4096,
            total: 1 << 20,
        };
        let bytes = tar_gz(&[("server", 0o755, &big)]);
        let (_d, r) = unpack_bytes(Format::TarGz, &bytes, "server", small);
        assert!(r.is_err(), "file limit");
        let bytes = zip(&[("server", 0o755, &big)]);
        let (_d, r) = unpack_bytes(Format::Zip, &bytes, "server", small);
        assert!(r.is_err(), "file limit (zip)");
        let few = Limits {
            entries: 2,
            ..Limits::DEFAULT
        };
        let bytes = tar_gz(&[
            ("a", 0o644, b"1"),
            ("b", 0o644, b"2"),
            ("server", 0o755, b"3"),
        ]);
        let (_d, r) = unpack_bytes(Format::TarGz, &bytes, "server", few);
        assert!(r.is_err(), "entry limit");
        let total = Limits {
            total: 15_000,
            ..Limits::DEFAULT
        };
        let bytes = zip(&[("a", 0o644, &big), ("server", 0o755, &big)]);
        let (_d, r) = unpack_bytes(Format::Zip, &bytes, "server", total);
        assert!(r.is_err(), "total limit");
    }

    #[test]
    fn a_missing_program_is_an_error() {
        let bytes = tar_gz(&[("other", 0o755, b"x")]);
        let (_d, r) = unpack_bytes(Format::TarGz, &bytes, "server", Limits::DEFAULT);
        assert!(r.expect_err("missing").to_string().contains("server"));
    }

    #[test]
    fn cancelling_stops_unpacking() {
        let dir = tempfile::tempdir().expect("tmp");
        let archive = dir.path().join("a.tar.gz");
        fs::write(&archive, tar_gz(&[("server", 0o755, b"x")])).expect("write");
        let dest = dir.path().join("out");
        fs::create_dir(&dest).expect("mkdir");
        let cancel = CancellationToken::new();
        cancel.cancel();
        let err = unpack(
            Format::TarGz,
            &archive,
            &dest,
            "server",
            Limits::DEFAULT,
            &cancel,
        )
        .expect_err("cancelled");
        assert_eq!(err.kind(), io::ErrorKind::Interrupted);
    }
}
