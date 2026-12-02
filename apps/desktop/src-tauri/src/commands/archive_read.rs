// SPDX-License-Identifier: GPL-3.0-or-later
//! Reading archives for the editor's archive viewer: zip (and the formats built on it: jar,
//! apk, whl, epub…), tar, gzip-compressed tar and single gzip files. Lists their entries, reads
//! one entry and extracts entries into a [`Sink`] (a folder on this device or on a host).
//!
//! Archives are untrusted input:
//! * entry names are checked before anything is written: absolute paths, `..`, drive letters
//!   and other names that would land outside the destination are skipped ([`safe_parts`]);
//! * links (symbolic and hard) and special files are never created, only reported;
//! * the number of entries and the bytes written are capped, counting the bytes that really
//!   come out of the decompressor (not the sizes the archive claims), so a zip bomb stops early;
//! * encrypted zip entries and unsupported compression methods are reported, not guessed at.
//!
//! Everything here is blocking I/O; the commands in `archive.rs` run it on a blocking thread.

use crate::error::{CmdError, CmdResult, ErrorCode};
use flate2::read::MultiGzDecoder;
use std::fmt;
use std::io::{self, BufReader, Read, Seek, SeekFrom};

/// Most entries listed or extracted.
pub const MAX_ENTRIES: usize = 100_000;
/// Most bytes one extracted entry may decompress to.
pub const MAX_ENTRY_BYTES: u64 = 4 << 30;
/// Most bytes one extraction (or one listing of a compressed tar) may decompress.
pub const MAX_TOTAL_BYTES: u64 = 8 << 30;
/// Past [`RATIO_FLOOR`] bytes, the most an extraction may write per byte of archive.
pub const MAX_RATIO: u64 = 1000;
pub const RATIO_FLOOR: u64 = 1 << 30;
/// Single gzip files up to this size are decompressed to tell their size; larger ones show
/// the size recorded at their end (modulo 4 GiB).
const GZ_COUNT_LIMIT: u64 = 64 << 20;
/// Most skipped entries named in an extraction report (the total is always counted).
const MAX_REPORTED: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Zip,
    Tar,
    TarGz,
    Gz,
}

impl Format {
    pub fn id(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::Tar => "tar",
            Self::TarGz => "tar.gz",
            Self::Gz => "gz",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    File,
    Dir,
    Symlink,
    /// Hard links, devices, FIFOs.
    Other,
}

/// One entry of an archive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// The entry's path, `/`-separated, without `./` and trailing `/`.
    pub path: String,
    pub size: u64,
    pub compressed_size: Option<u64>,
    /// Seconds since the epoch; for zip a wall-clock time (see [`Listing::local_times`]).
    pub mtime: Option<i64>,
    pub kind: Kind,
    pub encrypted: bool,
    pub link: Option<String>,
    /// The name would land outside the destination (`..`, absolute…): never extracted.
    pub unsafe_path: bool,
    pub mode: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct Listing {
    pub format: Format,
    pub items: Vec<Item>,
    /// More than [`MAX_ENTRIES`] entries, or the listing stopped early ([`Listing::warning`]).
    pub truncated: bool,
    /// Modification times are local wall-clock times (zip's MS-DOS times) written as UTC.
    pub local_times: bool,
    /// Why the listing stopped early (a damaged or cut-off archive, the size cap).
    pub warning: Option<String>,
}

/// A cap was hit while decompressing.
#[derive(Debug)]
pub struct LimitExceeded(pub String);

impl fmt::Display for LimitExceeded {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for LimitExceeded {}

/// A read error as a command error (caps keep their message).
pub fn read_error(e: &io::Error) -> CmdError {
    match e.get_ref().and_then(|x| x.downcast_ref::<LimitExceeded>()) {
        Some(l) => CmdError::invalid(l.0.clone()),
        None => CmdError::invalid(format!("the archive could not be read: {e}")),
    }
}

fn limit(message: String) -> io::Error {
    io::Error::other(LimitExceeded(message))
}

fn gib(n: u64) -> String {
    format!("{} GiB", n >> 30)
}

/// Counts the bytes that come out of a reader against a per-entry and a total cap.
struct Budget<'a, R> {
    inner: R,
    entry_left: u64,
    total: &'a mut u64,
    total_max: u64,
}

impl<R: Read> Read for Budget<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        let n64 = n as u64;
        if n64 > self.entry_left {
            return Err(limit(format!(
                "an entry is larger than {} once unpacked",
                gib(MAX_ENTRY_BYTES)
            )));
        }
        self.entry_left -= n64;
        *self.total += n64;
        if *self.total > self.total_max {
            return Err(limit(format!(
                "the archive unpacks to more than {} (a zip bomb?)",
                gib(self.total_max.max(1 << 30))
            )));
        }
        Ok(n)
    }
}

/// Fails once more than `max` bytes came out of `inner` (listing a compressed tar).
struct Capped<R> {
    inner: R,
    left: u64,
}

impl<R: Read> Read for Capped<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n as u64 > self.left {
            return Err(limit(format!(
                "the archive unpacks to more than {}",
                gib(MAX_TOTAL_BYTES)
            )));
        }
        self.left -= n as u64;
        Ok(n)
    }
}

// --- Names ------------------------------------------------------------------------------------

/// Names Windows reserves (`CON`, `NUL`, `COM1`…, with any extension).
fn windows_reserved(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or(part).to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ((stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.len() == 4
        && stem.as_bytes()[3].is_ascii_digit())
        || part.ends_with('.')
        || part.ends_with(' ')
}

/// The components of entry `name` (`/` or `\` separated, `.` and empty parts dropped), or
/// `None` if it would land outside the destination: absolute paths, `..`, drive letters (any
/// `:`), NUL bytes, control characters and, with `windows`, names Windows reserves.
pub fn safe_parts(name: &str, windows: bool) -> Option<Vec<&str>> {
    if name.starts_with(['/', '\\']) || name.contains('\0') {
        return None;
    }
    let mut parts = Vec::new();
    for part in name.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => return None,
            p if p.contains(':') || p.chars().any(char::is_control) => return None,
            p if windows && windows_reserved(p) => return None,
            p => parts.push(p),
        }
    }
    Some(parts)
}

/// How an entry is shown (and asked for): `/`-separated, without `./`, empty parts and trailing
/// `/`. Names that would leave the destination keep their `..` and leading `/`, so they are
/// never mistaken for a safe entry of the same name.
pub fn display_path(name: &str) -> String {
    let unsafe_name = safe_parts(name, false).is_none();
    let parts = name
        .split(['/', '\\'])
        .filter(|p| !p.is_empty() && *p != ".")
        .collect::<Vec<_>>()
        .join("/");
    if unsafe_name && name.starts_with(['/', '\\']) {
        format!("/{parts}")
    } else {
        parts
    }
}

// --- Format detection ---------------------------------------------------------------------------

fn read_up_to<R: Read>(r: &mut R, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(n)
}

/// Whether `b` starts with a tar header (ustar magic, or a valid old-style checksum).
fn is_tar_header(b: &[u8]) -> bool {
    if b.len() < 512 {
        return false;
    }
    if &b[257..262] == b"ustar" {
        return true;
    }
    let field = String::from_utf8_lossy(&b[148..156]);
    let Ok(stored) = u32::from_str_radix(field.trim_matches(|c: char| c == '\0' || c == ' '), 8)
    else {
        return false;
    };
    let sum: u32 = b[..512]
        .iter()
        .enumerate()
        .map(|(i, &x)| {
            if (148..156).contains(&i) {
                32
            } else {
                u32::from(x)
            }
        })
        .sum();
    // A header of zeros only (an empty archive) has no name: not taken for tar.
    sum == stored && b[0] != 0
}

/// The format of the archive in `r`, from its first bytes; `None` if it is none of them.
pub fn detect<R: Read + Seek>(r: &mut R) -> io::Result<Option<Format>> {
    r.seek(SeekFrom::Start(0))?;
    let mut head = [0u8; 512];
    let n = read_up_to(r, &mut head)?;
    let head = &head[..n];
    r.seek(SeekFrom::Start(0))?;
    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        return Ok(Some(Format::Zip));
    }
    if head.starts_with(&[0x1f, 0x8b]) {
        let mut inner = [0u8; 512];
        let k = read_up_to(
            &mut MultiGzDecoder::new(BufReader::new(&mut *r)),
            &mut inner,
        )
        .unwrap_or(0);
        r.seek(SeekFrom::Start(0))?;
        return Ok(Some(if is_tar_header(&inner[..k]) {
            Format::TarGz
        } else {
            Format::Gz
        }));
    }
    if is_tar_header(head) {
        return Ok(Some(Format::Tar));
    }
    // Zip files may start with other data (self-extracting archives, signed packages).
    let zip = zip::ZipArchive::new(&mut *r).is_ok();
    r.seek(SeekFrom::Start(0))?;
    Ok(zip.then_some(Format::Zip))
}

fn not_an_archive() -> CmdError {
    CmdError::new(
        ErrorCode::Unsupported,
        "This is not a zip, tar or gzip archive (or its format is not supported).",
    )
}

/// [`detect`] as a command result.
pub fn format_of<R: Read + Seek>(r: &mut R) -> CmdResult<Format> {
    detect(r)
        .map_err(|e| read_error(&e))?
        .ok_or_else(not_an_archive)
}

// --- Listing --------------------------------------------------------------------------------------

/// Seconds since the epoch of a civil date (proleptic Gregorian), as if it were UTC.
fn civil_seconds(y: i64, m: i64, d: i64, hh: i64, mm: i64, ss: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    days * 86_400 + hh * 3600 + mm * 60 + ss
}

fn zip_mtime(t: Option<zip::DateTime>) -> Option<i64> {
    let t = t?;
    if !t.is_valid() {
        return None;
    }
    Some(civil_seconds(
        i64::from(t.year()),
        i64::from(t.month()),
        i64::from(t.day()),
        i64::from(t.hour()),
        i64::from(t.minute()),
        i64::from(t.second()),
    ))
}

fn zip_error(e: &zip::result::ZipError) -> CmdError {
    use zip::result::ZipError as Z;
    match e {
        Z::UnsupportedArchive(m) => CmdError::new(
            ErrorCode::Unsupported,
            format!("unsupported zip entry: {m}"),
        ),
        Z::Io(io) => read_error(io),
        e => CmdError::invalid(format!("damaged zip archive: {e}")),
    }
}

fn zip_name(raw: &[u8], decoded: zip::result::ZipResult<std::borrow::Cow<'_, str>>) -> String {
    decoded.map_or_else(
        |_| String::from_utf8_lossy(raw).into_owned(),
        std::borrow::Cow::into_owned,
    )
}

fn zip_items<R: Read + Seek>(zip: &zip::ZipArchive<R>) -> CmdResult<(Vec<Item>, bool)> {
    let meta = zip.metadata();
    let total = meta.len();
    let mut items = Vec::with_capacity(total.min(MAX_ENTRIES));
    for i in 0..total.min(MAX_ENTRIES) {
        let e = meta.entry(i).map_err(|e| zip_error(&e))?;
        let name = zip_name(e.name_raw(), e.name());
        let kind = if e.is_dir() {
            Kind::Dir
        } else if e.is_symlink() {
            Kind::Symlink
        } else {
            Kind::File
        };
        items.push(Item {
            path: display_path(&name),
            size: e.size(),
            compressed_size: Some(e.compressed_size()),
            mtime: zip_mtime(e.last_modified()),
            kind,
            encrypted: e.encrypted(),
            link: None,
            unsafe_path: safe_parts(&name, false).is_none(),
            mode: e.unix_mode(),
        });
    }
    Ok((items, total > MAX_ENTRIES))
}

/// What a tar entry is; `None` for the metadata entries that are not files of their own.
fn tar_kind(t: tar::EntryType) -> Option<Kind> {
    if t.is_pax_global_extensions()
        || t.is_pax_local_extensions()
        || t.is_gnu_longname()
        || t.is_gnu_longlink()
    {
        None
    } else if t.is_dir() {
        Some(Kind::Dir)
    } else if t.is_symlink() {
        Some(Kind::Symlink)
    } else if t.is_file() || t.is_contiguous() || t.is_gnu_sparse() {
        Some(Kind::File)
    } else {
        Some(Kind::Other)
    }
}

fn tar_item<R: Read>(e: &tar::Entry<'_, R>) -> Option<Item> {
    let kind = tar_kind(e.header().entry_type())?;
    let raw = e.path_bytes();
    let name = String::from_utf8_lossy(&raw);
    let path = display_path(&name);
    if path.is_empty() {
        return None;
    }
    Some(Item {
        unsafe_path: safe_parts(&name, false).is_none(),
        path,
        size: if kind == Kind::File { e.size() } else { 0 },
        compressed_size: None,
        mtime: e.header().mtime().ok().and_then(|t| i64::try_from(t).ok()),
        kind,
        encrypted: false,
        link: e
            .link_name_bytes()
            .map(|l| String::from_utf8_lossy(&l).into_owned()),
        mode: e.header().mode().ok(),
    })
}

/// Lists tar entries; an error after the first entry stops the listing with a warning.
fn tar_items<R: Read>(
    entries: tar::Entries<'_, R>,
) -> CmdResult<(Vec<Item>, bool, Option<String>)> {
    let mut items = Vec::new();
    for (i, e) in entries.enumerate() {
        let e = match e {
            Ok(e) => e,
            Err(err) if i == 0 => return Err(read_error(&err)),
            Err(err) => return Ok((items, true, Some(read_error(&err).message))),
        };
        if items.len() >= MAX_ENTRIES {
            return Ok((items, true, None));
        }
        if let Some(item) = tar_item(&e) {
            items.push(item);
        }
    }
    Ok((items, false, None))
}

/// The name of the file in a single gzip file: from its header, else the archive's name
/// without `.gz`.
fn gz_name(header: Option<&flate2::GzHeader>, archive_name: &str) -> String {
    let from_header = header
        .and_then(flate2::GzHeader::filename)
        .map(|f| String::from_utf8_lossy(f).into_owned())
        .and_then(|f| {
            f.rsplit(['/', '\\'])
                .next()
                .filter(|n| safe_parts(n, true).is_some_and(|p| p.len() == 1))
                .map(str::to_owned)
        });
    if let Some(n) = from_header {
        return n;
    }
    let base = archive_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(archive_name);
    let compressed = std::path::Path::new(base)
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("gz") || x.eq_ignore_ascii_case("z"));
    let stem = if compressed {
        &base[..base.rfind('.').unwrap_or(base.len())]
    } else {
        base
    };
    if stem.is_empty() || stem == base {
        format!("{stem}.out")
    } else {
        stem.to_owned()
    }
}

fn gz_item<R: Read + Seek>(r: &mut R, archive_name: &str) -> CmdResult<Item> {
    let len = r.seek(SeekFrom::End(0)).map_err(|e| read_error(&e))?;
    r.seek(SeekFrom::Start(0)).map_err(|e| read_error(&e))?;
    let mut d = MultiGzDecoder::new(BufReader::new(&mut *r));
    let mut first = [0u8; 1];
    let got = read_up_to(&mut d, &mut first).map_err(|e| read_error(&e))?;
    let name = gz_name(d.header(), archive_name);
    let mtime = d
        .header()
        .map(flate2::GzHeader::mtime)
        .filter(|&t| t > 0)
        .map(i64::from);
    let size = if len <= GZ_COUNT_LIMIT {
        let mut capped = Capped {
            inner: d,
            left: MAX_TOTAL_BYTES,
        };
        got as u64 + io::copy(&mut capped, &mut io::sink()).map_err(|e| read_error(&e))?
    } else {
        // The size of the (last) member's data, modulo 4 GiB.
        drop(d);
        let mut isize = [0u8; 4];
        r.seek(SeekFrom::End(-4)).map_err(|e| read_error(&e))?;
        r.read_exact(&mut isize).map_err(|e| read_error(&e))?;
        u64::from(u32::from_le_bytes(isize))
    };
    Ok(Item {
        path: name,
        size,
        compressed_size: Some(len),
        mtime,
        kind: Kind::File,
        encrypted: false,
        link: None,
        unsafe_path: false,
        mode: None,
    })
}

/// Lists the archive in `r` (`archive_name` names the entry of a single gzip file).
pub fn list<R: Read + Seek>(mut r: R, archive_name: &str) -> CmdResult<Listing> {
    let format = format_of(&mut r)?;
    let mut listing = Listing {
        format,
        items: Vec::new(),
        truncated: false,
        local_times: false,
        warning: None,
    };
    match format {
        Format::Zip => {
            let zip = zip::ZipArchive::new(r).map_err(|e| zip_error(&e))?;
            let (items, truncated) = zip_items(&zip)?;
            listing.items = items;
            listing.truncated = truncated;
            listing.local_times = true;
        }
        Format::Tar => {
            let mut a = tar::Archive::new(r);
            let entries = a.entries_with_seek().map_err(|e| read_error(&e))?;
            (listing.items, listing.truncated, listing.warning) = tar_items(entries)?;
        }
        Format::TarGz => {
            let mut a = tar::Archive::new(Capped {
                inner: MultiGzDecoder::new(BufReader::new(r)),
                left: MAX_TOTAL_BYTES,
            });
            let entries = a.entries().map_err(|e| read_error(&e))?;
            (listing.items, listing.truncated, listing.warning) = tar_items(entries)?;
        }
        Format::Gz => listing.items = vec![gz_item(&mut r, archive_name)?],
    }
    Ok(listing)
}

// --- Reading one entry ----------------------------------------------------------------------------

/// The bytes of one entry, at most `max`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntryBytes {
    /// The bytes; empty when the entry is larger than `max`.
    pub bytes: Vec<u8>,
    pub too_large: bool,
    /// The entry's size (as far as it was read when it is too large).
    pub size: u64,
}

fn read_capped<R: Read>(r: R, max: u64, claimed: u64) -> CmdResult<EntryBytes> {
    if claimed > max {
        return Ok(EntryBytes {
            bytes: Vec::new(),
            too_large: true,
            size: claimed,
        });
    }
    let mut bytes = Vec::with_capacity(usize::try_from(claimed.min(max)).unwrap_or(0));
    // The claimed size is not trusted: never read more than `max` + 1.
    r.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| read_error(&e))?;
    let n = bytes.len() as u64;
    if n > max {
        return Ok(EntryBytes {
            bytes: Vec::new(),
            too_large: true,
            size: n.max(claimed),
        });
    }
    Ok(EntryBytes {
        bytes,
        too_large: false,
        size: n,
    })
}

fn entry_not_found(entry: &str) -> CmdError {
    CmdError::not_found(format!("{entry} is not a file in this archive"))
}

fn encrypted_entry(entry: &str) -> CmdError {
    CmdError::new(
        ErrorCode::Unsupported,
        format!("{entry} is encrypted; encrypted entries are not supported"),
    )
}

/// Reads file `entry` (as listed) of the archive in `r`, at most `max` bytes.
pub fn read_entry<R: Read + Seek>(
    mut r: R,
    archive_name: &str,
    entry: &str,
    max: u64,
) -> CmdResult<EntryBytes> {
    match format_of(&mut r)? {
        Format::Zip => {
            let mut zip = zip::ZipArchive::new(r).map_err(|e| zip_error(&e))?;
            let meta = zip.metadata();
            let found = (0..meta.len()).find_map(|i| {
                let e = meta.entry(i).ok()?;
                let name = zip_name(e.name_raw(), e.name());
                (display_path(&name) == entry && !e.is_dir() && !e.is_symlink())
                    .then(|| (i, e.encrypted(), e.size()))
            });
            let (i, encrypted, size) = found.ok_or_else(|| entry_not_found(entry))?;
            if encrypted {
                return Err(encrypted_entry(entry));
            }
            let f = zip.by_index(i).map_err(|e| zip_error(&e))?;
            read_capped(f, max, size)
        }
        Format::Tar => {
            let mut a = tar::Archive::new(r);
            let entries = a.entries_with_seek().map_err(|e| read_error(&e))?;
            tar_read(entries, entry, max)
        }
        Format::TarGz => {
            let mut a = tar::Archive::new(MultiGzDecoder::new(BufReader::new(r)));
            let entries = a.entries().map_err(|e| read_error(&e))?;
            tar_read(entries, entry, max)
        }
        Format::Gz => {
            let mut d = MultiGzDecoder::new(BufReader::new(r));
            let mut first = [0u8; 1];
            let got = read_up_to(&mut d, &mut first).map_err(|e| read_error(&e))?;
            if gz_name(d.header(), archive_name) != entry {
                return Err(entry_not_found(entry));
            }
            read_capped(io::Cursor::new(first[..got].to_vec()).chain(d), max, 0)
        }
    }
}

fn tar_read<R: Read>(entries: tar::Entries<'_, R>, entry: &str, max: u64) -> CmdResult<EntryBytes> {
    for e in entries {
        let e = e.map_err(|e| read_error(&e))?;
        if tar_kind(e.header().entry_type()) != Some(Kind::File) {
            continue;
        }
        if display_path(&String::from_utf8_lossy(&e.path_bytes())) == entry {
            let size = e.size();
            return read_capped(e, max, size);
        }
    }
    Err(entry_not_found(entry))
}

// --- Extracting -----------------------------------------------------------------------------------

/// What happened to one file or folder written by a [`Sink`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Written (bytes; 0 for folders).
    Done(u64),
    /// A file of that name exists and overwriting was not allowed.
    Exists,
    /// Something in the way (a folder where a file goes, a symbolic link): skipped.
    Blocked(String),
}

/// Metadata applied to an extracted file, where the destination allows it.
#[derive(Debug, Clone, Copy, Default)]
pub struct FileMeta {
    pub mode: Option<u32>,
    pub mtime: Option<i64>,
}

/// Where extracted entries go: folders and files by their checked path components below the
/// destination folder.
pub trait Sink {
    /// Whether the destination is a Windows file system (reserved names are refused).
    fn windows(&self) -> bool {
        false
    }
    /// Creates folder `parts` and the folders above it.
    fn dir(&mut self, parts: &[&str]) -> CmdResult<Outcome>;
    /// Writes file `parts` with the content read from `data`, as a new file (or replacing one
    /// with `overwrite`). Never follows a symbolic link at the destination. Errors reading
    /// `data` (caps) are returned as they are, after removing the partly written file.
    fn file(
        &mut self,
        parts: &[&str],
        overwrite: bool,
        meta: FileMeta,
        data: &mut dyn Read,
    ) -> CmdResult<Outcome>;
}

/// Why an entry was not extracted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    UnsafePath,
    Link,
    Special,
    Encrypted,
    Unsupported,
    Blocked,
}

#[derive(Debug, Clone, Default)]
pub struct Report {
    pub files: u64,
    pub dirs: u64,
    pub bytes: u64,
    /// Files that exist at the destination and were kept (overwrite not allowed).
    pub existing: Vec<String>,
    /// Skipped entries (at most [`MAX_REPORTED`]) and how many there were in all.
    pub skipped: Vec<(String, SkipReason)>,
    pub skipped_total: u64,
}

impl Report {
    fn skip(&mut self, path: &str, reason: SkipReason) {
        self.skipped_total += 1;
        if self.skipped.len() < MAX_REPORTED {
            self.skipped.push((path.to_owned(), reason));
        }
    }
}

/// What to extract: everything, or these entries (a folder takes everything below it).
#[derive(Debug, Clone)]
pub enum Selection {
    All,
    Paths(Vec<String>),
}

impl Selection {
    fn takes(&self, path: &str) -> bool {
        match self {
            Self::All => true,
            Self::Paths(ps) => ps.iter().any(|p| {
                let p = p.trim_end_matches('/');
                p.is_empty()
                    || path == p
                    || (path.len() > p.len()
                        && path.starts_with(p)
                        && path.as_bytes()[p.len()] == b'/')
            }),
        }
    }
}

/// Caps of one extraction.
#[derive(Debug, Clone, Copy)]
pub struct Caps {
    pub entries: usize,
    pub entry_bytes: u64,
    pub total_bytes: u64,
}

impl Caps {
    /// The caps for an archive of `archive_len` bytes (the ratio cap applies past 1 GiB).
    pub fn for_archive(archive_len: u64) -> Self {
        let by_ratio = archive_len.saturating_mul(MAX_RATIO).max(RATIO_FLOOR);
        Self {
            entries: MAX_ENTRIES,
            entry_bytes: MAX_ENTRY_BYTES,
            total_bytes: MAX_TOTAL_BYTES.min(by_ratio),
        }
    }
}

/// One entry on its way to the sink.
struct Pending<'a> {
    name: &'a str,
    kind: Kind,
    encrypted: bool,
    meta: FileMeta,
}

/// Extraction state shared by the formats.
struct Extractor<'s, 'p> {
    sink: &'s mut dyn Sink,
    selection: &'s Selection,
    overwrite: bool,
    caps: Caps,
    seen: usize,
    total: u64,
    report: Report,
    progress: &'p mut dyn FnMut(&Report),
}

impl Extractor<'_, '_> {
    /// Handles one entry; `data` opens its content (files only).
    fn entry<'r>(
        &mut self,
        p: &Pending<'_>,
        data: impl FnOnce() -> CmdResult<Box<dyn Read + 'r>>,
    ) -> CmdResult<()> {
        let path = display_path(p.name);
        if path.is_empty() || !self.selection.takes(&path) {
            return Ok(());
        }
        self.seen += 1;
        if self.seen > self.caps.entries {
            return Err(CmdError::invalid(format!(
                "the archive has more than {} entries",
                self.caps.entries
            )));
        }
        let windows = self.sink.windows();
        let Some(parts) = safe_parts(p.name, windows) else {
            self.report.skip(&path, SkipReason::UnsafePath);
            return Ok(());
        };
        match p.kind {
            Kind::Dir => match self.sink.dir(&parts)? {
                Outcome::Blocked(_) => self.report.skip(&path, SkipReason::Blocked),
                _ => self.report.dirs += 1,
            },
            Kind::Symlink => self.report.skip(&path, SkipReason::Link),
            Kind::Other => self.report.skip(&path, SkipReason::Special),
            Kind::File if p.encrypted => self.report.skip(&path, SkipReason::Encrypted),
            Kind::File => {
                if let Some((_, above)) = parts.split_last()
                    && !above.is_empty()
                    && let Outcome::Blocked(_) = self.sink.dir(above)?
                {
                    self.report.skip(&path, SkipReason::Blocked);
                    return Ok(());
                }
                let reader = match data() {
                    Ok(r) => r,
                    Err(e) if e.code == ErrorCode::Unsupported => {
                        self.report.skip(&path, SkipReason::Unsupported);
                        return Ok(());
                    }
                    Err(e) => return Err(e),
                };
                let mut budget = Budget {
                    inner: reader,
                    entry_left: self.caps.entry_bytes,
                    total: &mut self.total,
                    total_max: self.caps.total_bytes,
                };
                match self
                    .sink
                    .file(&parts, self.overwrite, p.meta, &mut budget)?
                {
                    Outcome::Done(n) => {
                        self.report.files += 1;
                        self.report.bytes += n;
                    }
                    Outcome::Exists => {
                        if self.report.existing.len() < MAX_ENTRIES {
                            self.report.existing.push(path);
                        }
                    }
                    Outcome::Blocked(_) => self.report.skip(&path, SkipReason::Blocked),
                }
                (self.progress)(&self.report);
            }
        }
        Ok(())
    }
}

/// Extracts the `selection` of the archive in `r` into `sink`. Stops with an error when a cap
/// is hit (what was written so far stays).
pub fn extract<R: Read + Seek>(
    mut r: R,
    archive_name: &str,
    selection: &Selection,
    overwrite: bool,
    sink: &mut dyn Sink,
    progress: &mut dyn FnMut(&Report),
) -> CmdResult<Report> {
    let format = format_of(&mut r)?;
    let len = r.seek(SeekFrom::End(0)).map_err(|e| read_error(&e))?;
    r.seek(SeekFrom::Start(0)).map_err(|e| read_error(&e))?;
    let mut x = Extractor {
        sink,
        selection,
        overwrite,
        caps: Caps::for_archive(len),
        seen: 0,
        total: 0,
        report: Report::default(),
        progress,
    };
    match format {
        Format::Zip => {
            let mut zip = zip::ZipArchive::new(r).map_err(|e| zip_error(&e))?;
            let meta = zip.metadata();
            for i in 0..meta.len() {
                let e = meta.entry(i).map_err(|e| zip_error(&e))?;
                let name = zip_name(e.name_raw(), e.name());
                let p = Pending {
                    name: &name,
                    kind: if e.is_dir() {
                        Kind::Dir
                    } else if e.is_symlink() {
                        Kind::Symlink
                    } else {
                        Kind::File
                    },
                    encrypted: e.encrypted(),
                    meta: FileMeta {
                        mode: e.unix_mode(),
                        mtime: None,
                    },
                };
                let zip = &mut zip;
                x.entry(&p, move || {
                    zip.by_index(i)
                        .map(|f| Box::new(f) as Box<dyn Read>)
                        .map_err(|e| zip_error(&e))
                })?;
            }
        }
        Format::Tar => {
            let mut a = tar::Archive::new(r);
            let entries = a.entries_with_seek().map_err(|e| read_error(&e))?;
            tar_extract(entries, &mut x)?;
        }
        Format::TarGz => {
            let mut a = tar::Archive::new(MultiGzDecoder::new(BufReader::new(r)));
            let entries = a.entries().map_err(|e| read_error(&e))?;
            tar_extract(entries, &mut x)?;
        }
        Format::Gz => {
            let mut d = MultiGzDecoder::new(BufReader::new(r));
            let mut first = [0u8; 1];
            let got = read_up_to(&mut d, &mut first).map_err(|e| read_error(&e))?;
            let name = gz_name(d.header(), archive_name);
            let mtime = d
                .header()
                .map(flate2::GzHeader::mtime)
                .filter(|&t| t > 0)
                .map(i64::from);
            let p = Pending {
                name: &name,
                kind: Kind::File,
                encrypted: false,
                meta: FileMeta { mode: None, mtime },
            };
            let head = first[..got].to_vec();
            x.entry(&p, move || Ok(Box::new(io::Cursor::new(head).chain(d))))?;
        }
    }
    Ok(x.report)
}

fn tar_extract<R: Read>(entries: tar::Entries<'_, R>, x: &mut Extractor<'_, '_>) -> CmdResult<()> {
    for e in entries {
        let mut e = e.map_err(|e| read_error(&e))?;
        let Some(kind) = tar_kind(e.header().entry_type()) else {
            continue;
        };
        let name = String::from_utf8_lossy(&e.path_bytes()).into_owned();
        let p = Pending {
            name: &name,
            kind,
            encrypted: false,
            meta: FileMeta {
                mode: e.header().mode().ok(),
                mtime: e.header().mtime().ok().and_then(|t| i64::try_from(t).ok()),
            },
        };
        x.entry(&p, || Ok(Box::new(&mut e)))?;
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::io::{Cursor, Write};

    /// A sink that keeps files in memory.
    #[derive(Default)]
    struct Mem {
        files: BTreeMap<String, Vec<u8>>,
        dirs: Vec<String>,
    }

    impl Sink for Mem {
        fn dir(&mut self, parts: &[&str]) -> CmdResult<Outcome> {
            let p = parts.join("/");
            if self.files.contains_key(&p) {
                return Ok(Outcome::Blocked("a file is in the way".into()));
            }
            self.dirs.push(p);
            Ok(Outcome::Done(0))
        }
        fn file(
            &mut self,
            parts: &[&str],
            overwrite: bool,
            _meta: FileMeta,
            data: &mut dyn Read,
        ) -> CmdResult<Outcome> {
            let p = parts.join("/");
            if self.files.contains_key(&p) && !overwrite {
                return Ok(Outcome::Exists);
            }
            let mut buf = Vec::new();
            data.read_to_end(&mut buf).map_err(|e| read_error(&e))?;
            let n = buf.len() as u64;
            self.files.insert(p, buf);
            Ok(Outcome::Done(n))
        }
    }

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in files {
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            if name.ends_with('/') {
                w.add_directory(*name, opts).unwrap();
            } else {
                w.start_file(*name, opts).unwrap();
                w.write_all(data).unwrap();
            }
        }
        w.finish().unwrap().into_inner()
    }

    fn tar_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut b = tar::Builder::new(Vec::new());
        for (name, data) in files {
            let mut h = tar::Header::new_gnu();
            h.set_size(data.len() as u64);
            h.set_mode(0o644);
            h.set_mtime(1_700_000_000);
            h.set_entry_type(tar::EntryType::Regular);
            // Written raw, so names the builder would refuse (`..`) get in too.
            let bytes = name.as_bytes();
            h.as_old_mut().name[..bytes.len()].copy_from_slice(bytes);
            h.set_cksum();
            b.append(&h, *data).unwrap();
        }
        b.into_inner().unwrap()
    }

    fn gz(data: &[u8]) -> Vec<u8> {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(data).unwrap();
        e.finish().unwrap()
    }

    fn all(r: Vec<u8>, name: &str, sel: &Selection, sink: &mut Mem) -> CmdResult<Report> {
        extract(Cursor::new(r), name, sel, false, sink, &mut |_| {})
    }

    #[test]
    fn lists_a_zip() {
        let z = zip_of(&[
            ("docs/", b""),
            ("docs/a.txt", b"hello"),
            ("b.bin", &[0u8; 100]),
        ]);
        let l = list(Cursor::new(z), "x.zip").unwrap();
        assert_eq!(l.format, Format::Zip);
        assert!(l.local_times);
        let paths: Vec<_> = l.items.iter().map(|i| (i.path.as_str(), i.kind)).collect();
        assert_eq!(
            paths,
            [
                ("docs", Kind::Dir),
                ("docs/a.txt", Kind::File),
                ("b.bin", Kind::File)
            ]
        );
        let a = &l.items[1];
        assert_eq!(a.size, 5);
        assert!(a.compressed_size.is_some());
        assert!(a.mtime.is_some());
        assert!(!a.encrypted && !a.unsafe_path);
    }

    #[test]
    fn lists_and_reads_a_tar_gz() {
        let t = gz(&tar_of(&[
            ("src/main.rs", b"fn main() {}"),
            ("README", b"hi"),
        ]));
        let l = list(Cursor::new(t.clone()), "x.tar.gz").unwrap();
        assert_eq!(l.format, Format::TarGz);
        assert_eq!(l.items.len(), 2);
        assert_eq!(l.items[0].path, "src/main.rs");
        assert_eq!(l.items[0].size, 12);
        assert_eq!(l.items[0].mtime, Some(1_700_000_000));
        let e = read_entry(Cursor::new(t.clone()), "x.tar.gz", "README", 100).unwrap();
        assert_eq!(e.bytes, b"hi");
        assert!(read_entry(Cursor::new(t), "x.tar.gz", "nope", 100).is_err());
    }

    #[test]
    fn lists_a_plain_tar_and_a_single_gzip_file() {
        let t = tar_of(&[("a.txt", b"abc")]);
        let l = list(Cursor::new(t), "x.tar").unwrap();
        assert_eq!(l.format, Format::Tar);
        assert_eq!(l.items[0].path, "a.txt");

        let g = gz(b"line\nline\n");
        let l = list(Cursor::new(g.clone()), "/var/log/syslog.2.gz").unwrap();
        assert_eq!(l.format, Format::Gz);
        assert_eq!(l.items[0].path, "syslog.2");
        assert_eq!(l.items[0].size, 10);
        let e = read_entry(Cursor::new(g), "syslog.2.gz", "syslog.2", 100).unwrap();
        assert_eq!(e.bytes, b"line\nline\n");
    }

    #[test]
    fn refuses_what_is_not_an_archive() {
        let e = list(Cursor::new(b"just some text".to_vec()), "x.zip").unwrap_err();
        assert_eq!(e.code, ErrorCode::Unsupported);
    }

    #[test]
    fn reads_entries_up_to_the_limit() {
        let z = zip_of(&[("big.txt", &[b'x'; 1000])]);
        let e = read_entry(Cursor::new(z.clone()), "x.zip", "big.txt", 999).unwrap();
        assert!(e.too_large && e.bytes.is_empty());
        let e = read_entry(Cursor::new(z), "x.zip", "big.txt", 1000).unwrap();
        assert_eq!(e.bytes.len(), 1000);
    }

    #[test]
    fn safe_parts_rejects_escapes() {
        assert_eq!(safe_parts("a/./b//c", false), Some(vec!["a", "b", "c"]));
        assert_eq!(safe_parts("a\\b", false), Some(vec!["a", "b"]));
        assert_eq!(safe_parts("./", false), Some(vec![]));
        assert_eq!(display_path("./a//b/"), "a/b");
        assert_eq!(display_path("/etc/passwd"), "/etc/passwd");
        assert_eq!(display_path("../x"), "../x");
        for bad in [
            "../x",
            "a/../../x",
            "a/..",
            "/etc/passwd",
            "\\windows\\x",
            "C:/x",
            "C:x",
            "a/b:stream",
            "a\0b",
            "a/\u{1b}b",
        ] {
            assert_eq!(safe_parts(bad, false), None, "{bad:?}");
        }
        assert_eq!(safe_parts("con.txt", true), None);
        assert_eq!(safe_parts("LPT1", true), None);
        assert_eq!(safe_parts("dir./x", true), None);
        assert!(safe_parts("con.txt", false).is_some());
        assert!(safe_parts("console.txt", true).is_some());
    }

    #[test]
    fn extraction_skips_zip_slip_entries() {
        let z = zip_of(&[
            ("ok/a.txt", b"a"),
            ("../evil.txt", b"x"),
            ("ok/../../evil2.txt", b"x"),
            ("/abs.txt", b"x"),
        ]);
        let l = list(Cursor::new(z.clone()), "x.zip").unwrap();
        assert_eq!(l.items.iter().filter(|i| i.unsafe_path).count(), 3);
        let mut sink = Mem::default();
        let r = all(z, "x.zip", &Selection::All, &mut sink).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(sink.files.keys().collect::<Vec<_>>(), ["ok/a.txt"]);
        assert_eq!(r.skipped_total, 3);
        assert!(
            r.skipped
                .iter()
                .all(|(_, why)| *why == SkipReason::UnsafePath)
        );
    }

    #[test]
    fn extraction_skips_tar_escapes_and_links() {
        let mut t = tar_of(&[("../up.txt", b"x"), ("fine.txt", b"ok")]);
        // A symlink pointing out of the destination, then a file written "through" it.
        let mut b = tar::Builder::new(Vec::new());
        let mut h = tar::Header::new_gnu();
        h.set_entry_type(tar::EntryType::Symlink);
        h.set_size(0);
        b.append_link(&mut h, "link", "/etc").unwrap();
        let mut h = tar::Header::new_gnu();
        h.set_size(1);
        b.append_data(&mut h, "link/passwd", &b"x"[..]).unwrap();
        let more = b.into_inner().unwrap();
        // Join the two archives: drop the end-of-archive blocks of the first.
        let end = t.len() - 1024;
        t.truncate(end);
        t.extend_from_slice(&more);
        let mut sink = Mem::default();
        let r = all(t, "x.tar", &Selection::All, &mut sink).unwrap();
        assert!(
            r.skipped
                .contains(&("../up.txt".into(), SkipReason::UnsafePath))
        );
        assert!(r.skipped.contains(&("link".into(), SkipReason::Link)));
        assert!(sink.files.contains_key("fine.txt"));
        // The memory sink has no links: the real sink refuses to write through one.
        assert!(sink.files.contains_key("link/passwd"));
    }

    #[test]
    fn extraction_counts_real_bytes_against_the_caps() {
        // 64 MiB of zeros compress to a few KiB; the bytes that come out are what count.
        let zeros = vec![0u8; 64 << 20];
        let z = zip_of(&[("bomb.bin", &zeros)]);
        assert!(z.len() < 200_000);
        let mut sink = Mem::default();
        let mut x = Extractor {
            sink: &mut sink,
            selection: &Selection::All,
            overwrite: false,
            caps: Caps {
                entries: 10,
                entry_bytes: 1 << 20,
                total_bytes: 1 << 30,
            },
            seen: 0,
            total: 0,
            report: Report::default(),
            progress: &mut |_| {},
        };
        let mut zip = zip::ZipArchive::new(Cursor::new(z)).unwrap();
        let p = Pending {
            name: "bomb.bin",
            kind: Kind::File,
            encrypted: false,
            meta: FileMeta::default(),
        };
        let err = x
            .entry(&p, || Ok(Box::new(zip.by_index(0).unwrap())))
            .unwrap_err();
        assert!(err.message.contains("larger than"), "{}", err.message);

        // The ratio cap: a small archive may not unpack to more than 1000× its size past 1 GiB.
        let caps = Caps::for_archive(1000);
        assert_eq!(caps.total_bytes, RATIO_FLOOR);
        assert_eq!(Caps::for_archive(1 << 40).total_bytes, MAX_TOTAL_BYTES);
    }

    #[test]
    fn extraction_caps_the_entry_count() {
        let names: Vec<String> = (0..20).map(|i| format!("f{i}")).collect();
        let files: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b"x"[..])).collect();
        let z = zip_of(&files);
        let mut sink = Mem::default();
        let mut zip = zip::ZipArchive::new(Cursor::new(z)).unwrap();
        let mut x = Extractor {
            sink: &mut sink,
            selection: &Selection::All,
            overwrite: false,
            caps: Caps {
                entries: 5,
                entry_bytes: 100,
                total_bytes: 1000,
            },
            seen: 0,
            total: 0,
            report: Report::default(),
            progress: &mut |_| {},
        };
        let mut result = Ok(());
        for (i, n) in names.iter().enumerate() {
            let p = Pending {
                name: n,
                kind: Kind::File,
                encrypted: false,
                meta: FileMeta::default(),
            };
            let zip = &mut zip;
            result = x.entry(&p, move || Ok(Box::new(zip.by_index(i).unwrap())));
            if result.is_err() {
                break;
            }
        }
        assert!(result.unwrap_err().message.contains("more than 5 entries"));
        assert_eq!(sink.files.len(), 5);
    }

    #[test]
    fn extraction_keeps_existing_files_and_follows_the_selection() {
        let z = zip_of(&[("a/x.txt", b"new"), ("a/y.txt", b"y"), ("b/z.txt", b"z")]);
        let mut sink = Mem::default();
        sink.files.insert("a/x.txt".into(), b"old".to_vec());
        let sel = Selection::Paths(vec!["a".into()]);
        let r = all(z.clone(), "x.zip", &sel, &mut sink).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(r.existing, ["a/x.txt"]);
        assert_eq!(sink.files["a/x.txt"], b"old");
        assert!(!sink.files.contains_key("b/z.txt"));
        // Confirmed: overwrite just those.
        let sel = Selection::Paths(r.existing.clone());
        let r = extract(Cursor::new(z), "x.zip", &sel, true, &mut sink, &mut |_| {}).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(sink.files["a/x.txt"], b"new");
    }

    #[test]
    fn tar_gz_bombs_stop_listing_with_a_warning() {
        // Listing decompresses through `Capped`; a small cap stands in for the 8 GiB one.
        let t = gz(&tar_of(&[("a", &[0u8; 4096]), ("b", &[0u8; 4096])]));
        let mut a = tar::Archive::new(Capped {
            inner: MultiGzDecoder::new(BufReader::new(Cursor::new(t))),
            left: 2048,
        });
        let (items, truncated, warning) = tar_items(a.entries().unwrap()).unwrap();
        assert_eq!(items.len(), 1);
        assert!(truncated);
        assert!(warning.unwrap().contains("more than"));
    }

    #[test]
    fn encrypted_zip_entries_are_reported_not_read() {
        use zip::unstable::write::FileOptionsExt as _;
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default()
            .with_deprecated_encryption(b"secret")
            .unwrap();
        w.start_file("secret.txt", opts).unwrap();
        w.write_all(b"top secret").unwrap();
        w.start_file("plain.txt", zip::write::SimpleFileOptions::default())
            .unwrap();
        w.write_all(b"hello").unwrap();
        let z = w.finish().unwrap().into_inner();
        let listing = list(Cursor::new(z.clone()), "x.zip").unwrap();
        assert!(listing.items[0].encrypted);
        assert!(!listing.items[1].encrypted);
        let err = read_entry(Cursor::new(z.clone()), "x.zip", "secret.txt", 100).unwrap_err();
        assert_eq!(err.code, ErrorCode::Unsupported);
        let mut sink = Mem::default();
        let r = all(z, "x.zip", &Selection::All, &mut sink).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(
            r.skipped,
            [("secret.txt".to_owned(), SkipReason::Encrypted)]
        );
    }

    #[test]
    fn zip_dates_become_seconds() {
        assert_eq!(civil_seconds(1970, 1, 1, 0, 0, 0), 0);
        assert_eq!(civil_seconds(2024, 2, 29, 12, 30, 15), 1_709_209_815);
    }
}
