// SPDX-License-Identifier: GPL-3.0-or-later
//! The files of a place without SFTP (a container), through short POSIX `sh` scripts.
//!
//! [`ExecFs`] is a [`FileSystem`] whose every operation runs `sh -c <script> termwire <args>`
//! where its programs run ([`Exec`]; for a container, `docker exec -i <id>` in front). The
//! scripts are constants: paths and modes are only ever positional arguments, so no file name
//! is read as shell syntax. They need `sh`, `stat`, `cat` and the usual file tools, as BusyBox
//! (Alpine, distroless debug images), GNU coreutils and BSD userlands (FreeBSD containers) have
//! them, and print a status line first: `OK`, or `E:<code>` and the tool's words, read into an
//! [`FsError`].
//!
//! Listings separate names with NUL bytes (no file name holds one) and read the metadata of a
//! directory's entries with one `stat` call per group of names, falling back to one per name
//! when that does not add up (an entry went away meanwhile, or the names were too many for one
//! command line).

pub mod parse;

use crate::exec::{Exec, ExecError, ExecOptions};
use async_trait::async_trait;
use parse::{BSD_STAT_FORMAT, Kind, ListingError, STAT_FORMAT, Stat};
use sftp_engine::path::{remote_file_name, remote_join, remote_parent, validate_name};
use sftp_engine::{
    DiskUsage, Entry, EntryKind, FileReader, FileSystem, FileWriter, FsError, FsKind, RemoveLimits,
    RemoveStats, WriteMode,
};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

/// Most entries one listing reads (as over SFTP).
pub const MAX_LIST_ENTRIES: usize = 250_000;
/// Most output one listing may print.
const MAX_LIST_OUTPUT: usize = 64 * 1024 * 1024;
/// Most output of any other script.
const MAX_OUTPUT: usize = 1024 * 1024;
/// How long one operation may take (listing a big directory through a slow cluster included).
const TIMEOUT: Duration = Duration::from_mins(1);
/// Longest status line read before a file's content.
const MAX_HEADER: usize = 4096;

/// Every script starts with this: byte-wise names and English messages from the tools, and
/// `pick_stat`, which scripts that read metadata call first. It sets `$S` to `stat`'s format
/// option and `$F` (a metadata line, see [`parse::stat_line`]), `$T` (the raw mode in hex) and
/// `$Z` (the size) to its formats, for GNU and BusyBox `stat -c` or BSD `stat -f`.
fn prelude() -> String {
    format!(
        "LC_ALL=C; export LC_ALL
pick_stat() {{
  if stat -c %f -- / >/dev/null 2>&1; then S=-c F='{STAT_FORMAT}' T=%f Z=%s
  else S=-f F='{BSD_STAT_FORMAT}' T=%Xp Z=%z; fi
}}
"
    )
}

/// `$1` directory, `$2` `slow` for a `stat` per name. See [`parse::listing`].
const LIST: &str = r#"d=$1; m=$2
pick_stat
cd -- "$d" 2>/dev/null || {
  if [ ! -e "$d" ]; then echo E:NOENT; elif [ ! -d "$d" ]; then echo E:NOTDIR; else echo E:ACCES; fi
  exit 0
}
echo OK
k=0
IFS=
for p in '*' '.[!.]*' '..?*'; do
  set -- $p
  if [ "$#" -eq 1 ] && [ ! -e "$1" ] && [ ! -L "$1" ]; then continue; fi
  printf 'G%s\n' "$#"
  printf '%s\0' "$@"
  echo S
  if [ "$m" = slow ]; then
    for n in "$@"; do stat $S "$F" -- "$n" 2>/dev/null || echo -; done
  else
    stat $S "$F" -- "$@" 2>/dev/null
  fi
  echo L
  i=0
  for n in "$@"; do
    i=$((i+1))
    if [ -L "$n" ] && [ "$k" -lt 256 ]; then
      k=$((k+1))
      # Only a link that leads somewhere is followed: BSD `stat -L` describes a dangling one.
      t=-; [ -e "$n" ] && { t=$(stat -L $S "$T" -- "$n" 2>/dev/null) || t=-; }
      printf '%s %s\n' "$i" "${t:--}"
    fi
  done
done
echo Z
"#;

/// `$1` path, `$2` `L` to follow a symlink.
const STAT: &str = r#"pick_stat
if [ "$2" = L ]; then
  [ -e "$1" ] || { echo E:NOENT; exit 0; }
  s=$(stat -L $S "$F" -- "$1" 2>&1) || { printf 'E:IO %s\n' "$s"; exit 0; }
else
  [ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
  s=$(stat $S "$F" -- "$1" 2>&1) || { printf 'E:IO %s\n' "$s"; exit 0; }
fi
echo OK; printf '%s\n' "$s"
"#;

const CANONICALIZE: &str = r#"[ -e "$1" ] || { echo E:NOENT; exit 0; }
if r=$(readlink -f -- "$1" 2>/dev/null) && [ -n "$r" ]; then echo OK; printf '%s\n' "$r"; exit 0; fi
if [ -d "$1" ] && r=$(cd -P -- "$1" && pwd -P); then echo OK; printf '%s\n' "$r"; exit 0; fi
echo 'E:IO cannot resolve the path'
"#;

const HOME: &str = r#"echo OK; printf '%s\n' "${HOME:-/}""#;

/// `$1` path, `$2` its parent.
const MKDIR: &str = r#"if [ -e "$1" ] || [ -L "$1" ]; then echo E:EXIST; exit 0; fi
[ -d "$2" ] || { echo E:NOENT; exit 0; }
e=$(mkdir -- "$1" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

const REMOVE_FILE: &str = r#"[ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
if [ -d "$1" ] && [ ! -L "$1" ]; then echo E:ISDIR; exit 0; fi
e=$(rm -f -- "$1" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

const REMOVE_DIR: &str = r#"[ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
if [ ! -d "$1" ] || [ -L "$1" ]; then echo E:NOTDIR; exit 0; fi
e=$(rmdir -- "$1" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

/// `$1` path: counts what it holds (`<files> <dirs>`), then removes it. `rm -r` never follows
/// symlinks: a symlink to a directory is removed, not what it points to.
const REMOVE_TREE: &str = r#"[ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
case $1 in /|//|/.|/..) echo 'E:INVAL refusing to remove /'; exit 0 ;; esac
f=0; d=0
if [ -d "$1" ] && [ ! -L "$1" ] && command -v find >/dev/null 2>&1; then
  f=$(find "$1" ! -type d 2>/dev/null | wc -l); d=$(find "$1" -type d 2>/dev/null | wc -l)
elif [ ! -d "$1" ] || [ -L "$1" ]; then f=1
fi
e=$(rm -rf -- "$1" 2>&1)
if [ -e "$1" ] || [ -L "$1" ]; then printf 'E:IO %s\n' "$e"; exit 0; fi
echo OK; echo $f $d
"#;

/// `$1` from, `$2` to; fails when `$2` exists (SFTP's rename).
const RENAME: &str = r#"[ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
if [ -e "$2" ] || [ -L "$2" ]; then echo E:EXIST; exit 0; fi
e=$(mv -- "$1" "$2" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

/// `$1` from, `$2` to; replaces a file at `$2`, never a directory (`mv` would move `$1` into
/// it).
const RENAME_REPLACE: &str = r#"[ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
if [ -d "$2" ] && [ ! -L "$2" ]; then echo E:ISDIR; exit 0; fi
e=$(mv -f -- "$1" "$2" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

/// `$1` path, `$2` octal mode.
const CHMOD: &str = r#"[ -e "$1" ] || { echo E:NOENT; exit 0; }
e=$(chmod -- "$2" "$1" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

/// `$1` path, `$2` Unix seconds, `$3` the same as `[[CC]YY]MMDDhhmm.ss` in UTC (for a `touch`
/// without `-d @…`).
const TOUCH: &str = r#"[ -e "$1" ] || [ -L "$1" ] || { echo E:NOENT; exit 0; }
if touch -c -d "@$2" -- "$1" 2>/dev/null; then echo OK; exit 0; fi
e=$(TZ=UTC0 touch -c -t "$3" -- "$1" 2>&1) && echo OK || printf 'E:IO %s\n' "$e"
"#;

const READ_LINK: &str = r#"[ -L "$1" ] || { if [ -e "$1" ]; then echo 'E:IO not a symbolic link'; else echo E:NOENT; fi; exit 0; }
e=$(readlink -- "$1" 2>&1) && { echo OK; printf '%s\n' "$e"; } || printf 'E:IO %s\n' "$e"
"#;

const DF: &str = r#"o=$(df -Pk -- "$1" 2>/dev/null) && { echo OK; printf '%s\n' "$o"; } || echo E:UNSUPPORTED
"#;

/// `$1` path, `$2` the first byte to read, counted from 1.
const READ: &str = r#"[ -e "$1" ] || { echo E:NOENT; exit 0; }
[ -d "$1" ] && { echo E:ISDIR; exit 0; }
[ -r "$1" ] || { echo E:ACCES; exit 0; }
echo OK
if [ "$2" = 1 ]; then exec cat -- "$1"; else exec tail -c "+$2" -- "$1"; fi
"#;

/// `$1` path, `$2` `new`, `trunc` or `resume`, `$3` the offset to resume at. Prints `OK` once
/// the file is open, then copies stdin into it and prints `DONE`. Resuming cuts the file at the
/// offset with `truncate`, or where there is none (BSD) with `dd`, which cuts its output file
/// where it starts writing.
const WRITE: &str = r#"case $2 in
new)
  if ! ( set -C; : > "$1" ) 2>/dev/null; then
    if [ -e "$1" ] || [ -L "$1" ]; then echo E:EXIST; else e=$( (: > "$1") 2>&1 ); printf 'E:IO %s\n' "$e"; fi
    exit 0
  fi ;;
trunc)
  if [ -d "$1" ]; then echo E:ISDIR; exit 0; fi
  e=$( (: > "$1") 2>&1 ) || { printf 'E:IO %s\n' "$e"; exit 0; } ;;
resume)
  if [ -L "$1" ]; then echo E:UNSAFE; exit 0; fi
  [ -f "$1" ] || { echo E:NOENT; exit 0; }
  pick_stat
  s=$(stat $S "$Z" -- "$1" 2>/dev/null) || s=0
  [ "$s" -ge "$3" ] || { echo 'E:IO the file is shorter than the offset'; exit 0; }
  if command -v truncate >/dev/null 2>&1; then
    e=$(truncate -s "$3" -- "$1" 2>&1) || { printf 'E:IO %s\n' "$e"; exit 0; }
  elif command -v dd >/dev/null 2>&1; then
    e=$(dd if=/dev/null of="$1" bs=1 seek="$3" 2>&1) || { printf 'E:IO %s\n' "$e"; exit 0; }
    s=$(stat $S "$Z" -- "$1" 2>/dev/null) || s=
    [ "$s" = "$3" ] || { echo 'E:IO the file could not be cut at the offset'; exit 0; }
  else
    echo E:UNSUPPORTED; exit 0
  fi ;;
*) echo 'E:INVAL mode'; exit 0 ;;
esac
echo OK
if [ "$2" = resume ]; then cat >> "$1"; else cat > "$1"; fi && echo DONE
"#;

/// The files of the place `exec` runs programs in, through `sh` scripts.
#[derive(Debug, Clone)]
pub struct ExecFs {
    exec: Arc<dyn Exec>,
}

impl ExecFs {
    #[must_use]
    pub fn new(exec: Arc<dyn Exec>) -> Self {
        Self { exec }
    }

    /// Where the scripts run.
    #[must_use]
    pub fn exec(&self) -> &Arc<dyn Exec> {
        &self.exec
    }

    fn argv(script: &str, args: &[&str]) -> Vec<String> {
        let mut v = vec![
            "sh".to_owned(),
            "-c".to_owned(),
            format!("{}{script}", prelude()),
            "termwire".to_owned(),
        ];
        v.extend(args.iter().map(|a| (*a).to_owned()));
        v
    }

    /// Runs `script` and returns what follows its `OK` line.
    async fn run(
        &self,
        script: &str,
        args: &[&str],
        path: &str,
        max: usize,
    ) -> Result<Vec<u8>, FsError> {
        check(args)?;
        let out = self
            .exec
            .output(
                &Self::argv(script, args),
                ExecOptions {
                    max_output: max,
                    timeout: Some(TIMEOUT),
                    ..ExecOptions::default()
                },
            )
            .await
            .map_err(|e| exec_error(&e, path))?;
        let (status, rest) = split_line(&out.stdout);
        match status {
            b"OK" => Ok(rest.to_vec()),
            s if s.starts_with(b"E:") => Err(status_error(s, path)),
            _ => Err(failed(out.exit_status, &out.stderr, path)),
        }
    }

    async fn stat_with(&self, path: &str, follow: bool) -> Result<Entry, FsError> {
        let out = self
            .run(
                STAT,
                &[path, if follow { "L" } else { "" }],
                path,
                MAX_OUTPUT,
            )
            .await?;
        let line = String::from_utf8_lossy(split_line(&out).0).into_owned();
        let stat = parse::stat_line(&line)
            .ok_or_else(|| FsError::Remote(format!("{path}: unreadable metadata")))?;
        let name = remote_file_name(path).unwrap_or_else(|| path.to_owned());
        Ok(entry(name, path.to_owned(), &stat, None))
    }

    /// Starts `script` with its stdin and stdout as a stream and reads its status line.
    async fn open(
        &self,
        script: &str,
        args: &[&str],
        path: &str,
    ) -> Result<BufReader<crate::exec::Stream>, FsError> {
        check(args)?;
        let stream = self
            .exec
            .stream(&Self::argv(script, args))
            .await
            .map_err(|e| exec_error(&e, path))?;
        let stderr = stream.stderr_reader();
        let mut io = BufReader::new(stream);
        let mut status = Vec::new();
        (&mut io)
            .take(MAX_HEADER as u64)
            .read_until(b'\n', &mut status)
            .await
            .map_err(|e| FsError::Io(format!("{path}: {e}")))?;
        let status = status.strip_suffix(b"\n").unwrap_or(&status);
        match status {
            b"OK" => Ok(io),
            s if s.starts_with(b"E:") => Err(status_error(s, path)),
            _ => Err(failed(None, stderr().as_bytes(), path)),
        }
    }
}

/// Refuses arguments no path or mode holds, before anything starts.
fn check(args: &[&str]) -> Result<(), FsError> {
    match args.iter().find(|a| a.contains('\0')) {
        Some(a) => Err(FsError::UnsafePath((*a).to_owned())),
        None => Ok(()),
    }
}

/// The first line of `b` and what follows it.
fn split_line(b: &[u8]) -> (&[u8], &[u8]) {
    match b.iter().position(|&c| c == b'\n') {
        Some(i) => (&b[..i], &b[i + 1..]),
        None => (b, &[]),
    }
}

/// A tool's words (in English: the scripts run with `LC_ALL=C`) as an error.
fn from_message(msg: &str, path: &str) -> FsError {
    let m = msg.to_ascii_lowercase();
    let p = path.to_owned();
    if m.contains("permission denied")
        || m.contains("operation not permitted")
        || m.contains("read-only file system")
    {
        FsError::PermissionDenied(p)
    } else if m.contains("no such file") {
        FsError::NotFound(p)
    } else if m.contains("file exists") {
        FsError::AlreadyExists(p)
    } else if m.contains("not a directory") {
        FsError::NotADirectory(p)
    } else if m.contains("is a directory") {
        FsError::IsADirectory(p)
    } else {
        let msg = msg.trim();
        FsError::Remote(if msg.is_empty() {
            p
        } else {
            format!("{p}: {}", msg.chars().take(300).collect::<String>())
        })
    }
}

/// An `E:<code> [words]` status line as an error.
fn status_error(line: &[u8], path: &str) -> FsError {
    let line = String::from_utf8_lossy(&line[2..]).into_owned();
    let (code, msg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
    let p = path.to_owned();
    match code {
        "NOENT" => FsError::NotFound(p),
        "ACCES" => FsError::PermissionDenied(p),
        "EXIST" => FsError::AlreadyExists(p),
        "NOTDIR" => FsError::NotADirectory(p),
        "ISDIR" => FsError::IsADirectory(p),
        "UNSAFE" => FsError::UnsafePath(p),
        "UNSUPPORTED" => FsError::Unsupported(p),
        _ => from_message(msg, path),
    }
}

/// A script that printed no status line: the container could not run it.
fn failed(status: Option<u32>, stderr: &[u8], path: &str) -> FsError {
    let msg = String::from_utf8_lossy(stderr);
    let lower = msg.to_ascii_lowercase();
    if matches!(status, Some(126 | 127))
        || lower.contains("executable file not found")
        || lower.contains("no such file or directory") && lower.contains("exec")
    {
        return FsError::Unsupported(
            "this container has no shell (sh), so its files cannot be browsed".into(),
        );
    }
    if lower.contains("no such container")
        || lower.contains("is not running")
        || lower.contains("notfound")
        || lower.contains("not found")
    {
        return FsError::ConnectionLost(msg.trim().chars().take(300).collect());
    }
    from_message(&msg, path)
}

fn exec_error(e: &ExecError, path: &str) -> FsError {
    match e {
        ExecError::NotFound(p) => FsError::Unsupported(format!("{p} is not installed")),
        ExecError::OutputLimit(_) => {
            FsError::LimitExceeded(format!("{path} has more than {MAX_LIST_ENTRIES} entries"))
        }
        ExecError::Ssh(_) => FsError::ConnectionLost(e.to_string()),
        ExecError::Timeout(_) | ExecError::Refused(_) | ExecError::Io(_) => {
            FsError::Io(format!("{path}: {e}"))
        }
    }
}

fn time(secs: Option<u64>) -> Option<SystemTime> {
    secs.map(|s| UNIX_EPOCH + Duration::from_secs(s))
}

fn kind(k: Kind) -> EntryKind {
    match k {
        Kind::File => EntryKind::File,
        Kind::Dir => EntryKind::Dir,
        Kind::Symlink => EntryKind::Symlink,
        Kind::Other => EntryKind::Other,
    }
}

fn entry(name: String, path: String, s: &Stat, target: Option<u32>) -> Entry {
    Entry {
        hidden: name.starts_with('.'),
        name,
        path,
        kind: kind(s.kind()),
        size: s.size,
        modified: time(s.modified),
        accessed: time(s.accessed),
        permissions: Some(s.mode & 0o7777),
        uid: s.uid,
        gid: s.gid,
        owner: s.owner.clone(),
        group: s.group.clone(),
        // What a link leads to, followed to the end, is never a link itself.
        link_target_kind: target
            .map(Kind::of_mode)
            .filter(|k| *k != Kind::Symlink)
            .map(kind),
    }
}

fn unix_secs(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// `secs` as `touch -t`'s `CCYYMMDDhhmm.ss` (UTC).
fn touch_stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}{m:02}{d:02}{:02}{:02}.{:02}",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[async_trait]
impl FileSystem for ExecFs {
    fn kind(&self) -> FsKind {
        FsKind::Remote
    }

    fn join(&self, dir: &str, name: &str) -> Result<String, FsError> {
        remote_join(dir, name)
    }

    fn parent(&self, path: &str) -> Option<String> {
        remote_parent(path)
    }

    fn file_name(&self, path: &str) -> Option<String> {
        remote_file_name(path)
    }

    async fn list(&self, path: &str) -> Result<Vec<Entry>, FsError> {
        let mut listed = None;
        for mode in ["", "slow"] {
            let out = self.run(LIST, &[path, mode], path, MAX_LIST_OUTPUT).await?;
            match parse::listing(&out, MAX_LIST_ENTRIES) {
                Ok(l) => {
                    listed = Some(l);
                    break;
                }
                Err(ListingError::Mismatch) => {}
                Err(ListingError::Malformed(what)) => {
                    return Err(FsError::Remote(format!(
                        "{path}: unreadable listing ({what})"
                    )));
                }
            }
        }
        let listed =
            listed.ok_or_else(|| FsError::Remote(format!("{path}: unreadable listing")))?;
        let mut entries = Vec::with_capacity(listed.len());
        for l in listed {
            // A name a container made up to escape the directory (`../x`, `a/b`) is left out.
            if validate_name(&l.name).is_err() {
                tracing::debug!("skipping unsafe name in {path}");
                continue;
            }
            let child = remote_join(path, &l.name)?;
            entries.push(entry(l.name, child, &l.stat, l.target));
        }
        Ok(entries)
    }

    async fn stat(&self, path: &str) -> Result<Entry, FsError> {
        self.stat_with(path, true).await
    }

    async fn lstat(&self, path: &str) -> Result<Entry, FsError> {
        self.stat_with(path, false).await
    }

    async fn canonicalize(&self, path: &str) -> Result<String, FsError> {
        let out = self.run(CANONICALIZE, &[path], path, MAX_OUTPUT).await?;
        let p = String::from_utf8_lossy(split_line(&out).0).into_owned();
        if p.starts_with('/') {
            Ok(p)
        } else {
            Err(FsError::Remote(format!(
                "{path}: not resolved to an absolute path"
            )))
        }
    }

    async fn home(&self) -> Result<String, FsError> {
        let out = self.run(HOME, &[], "~", MAX_OUTPUT).await?;
        let p = String::from_utf8_lossy(split_line(&out).0).into_owned();
        Ok(if p.starts_with('/') {
            p
        } else {
            "/".to_owned()
        })
    }

    async fn mkdir(&self, path: &str) -> Result<(), FsError> {
        let parent = remote_parent(path).unwrap_or_else(|| "/".to_owned());
        self.run(MKDIR, &[path, &parent], path, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn remove_file(&self, path: &str) -> Result<(), FsError> {
        self.run(REMOVE_FILE, &[path], path, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn remove_dir(&self, path: &str) -> Result<(), FsError> {
        self.run(REMOVE_DIR, &[path], path, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FsError> {
        self.run(RENAME, &[from, to], from, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn rename_replace(&self, from: &str, to: &str) -> Result<(), FsError> {
        self.run(RENAME_REPLACE, &[from, to], from, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn chmod(&self, path: &str, mode: u32) -> Result<(), FsError> {
        let mode = format!("{:o}", mode & 0o7777);
        self.run(CHMOD, &[path, &mode], path, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn set_times(
        &self,
        path: &str,
        modified: SystemTime,
        _accessed: Option<SystemTime>,
    ) -> Result<(), FsError> {
        let secs = unix_secs(modified);
        let (at, stamp) = (secs.to_string(), touch_stamp(secs));
        self.run(TOUCH, &[path, &at, &stamp], path, MAX_OUTPUT)
            .await
            .map(drop)
    }

    async fn read_link(&self, path: &str) -> Result<String, FsError> {
        let out = self.run(READ_LINK, &[path], path, MAX_OUTPUT).await?;
        Ok(String::from_utf8_lossy(split_line(&out).0).into_owned())
    }

    async fn disk_usage(&self, path: &str) -> Result<Option<DiskUsage>, FsError> {
        match self.run(DF, &[path], path, MAX_OUTPUT).await {
            Ok(out) => Ok(parse::df(&out).map(|(total, available)| DiskUsage { total, available })),
            Err(FsError::Unsupported(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    async fn open_read(&self, path: &str, offset: u64) -> Result<FileReader, FsError> {
        let first = offset.saturating_add(1).to_string();
        let io = self.open(READ, &[path, &first], path).await?;
        Ok(Box::new(io))
    }

    async fn open_write(&self, path: &str, mode: WriteMode) -> Result<FileWriter, FsError> {
        let (how, offset) = match mode {
            WriteMode::Truncate => ("trunc", 0),
            WriteMode::CreateNew => ("new", 0),
            WriteMode::Resume { offset } => ("resume", offset),
        };
        let offset = offset.to_string();
        let io = self.open(WRITE, &[path, how, &offset], path).await?;
        Ok(Box::new(Writer {
            io: Some(io),
            closing: None,
            path: path.to_owned(),
        }))
    }

    async fn remove_dir_recursive(
        &self,
        path: &str,
        _limits: RemoveLimits,
    ) -> Result<RemoveStats, FsError> {
        // One `rm -r` in the container instead of a command per entry.
        let out = self.run(REMOVE_TREE, &[path], path, MAX_OUTPUT).await?;
        let counts = String::from_utf8_lossy(split_line(&out).0).into_owned();
        let mut n = counts
            .split_whitespace()
            .map(|v| v.parse::<u64>().unwrap_or(0));
        Ok(RemoveStats {
            files: n.next().unwrap_or(0),
            dirs: n.next().unwrap_or(0),
        })
    }
}

type Closing = Pin<Box<dyn Future<Output = std::io::Result<()>> + Send>>;

/// A file being written: the script's stdin. Shutting it down closes stdin and waits for the
/// script's `DONE`, so a failed write (a full disk) is an error of `shutdown`.
struct Writer {
    io: Option<BufReader<crate::exec::Stream>>,
    closing: Option<Closing>,
    path: String,
}

fn gone() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::BrokenPipe, "the file is closed")
}

impl AsyncWrite for Writer {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut().io.as_mut() {
            Some(io) => Pin::new(io).poll_write(cx, buf),
            None => std::task::Poll::Ready(Err(gone())),
        }
    }

    fn poll_flush(
        self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut().io.as_mut() {
            Some(io) => Pin::new(io).poll_flush(cx),
            None => std::task::Poll::Ready(Ok(())),
        }
    }

    fn poll_shutdown(
        self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if this.closing.is_none() {
            let Some(mut io) = this.io.take() else {
                return std::task::Poll::Ready(Ok(()));
            };
            let path = this.path.clone();
            this.closing = Some(Box::pin(async move {
                io.shutdown().await?;
                let mut rest = Vec::new();
                (&mut io)
                    .take(MAX_HEADER as u64)
                    .read_to_end(&mut rest)
                    .await?;
                if split_line(&rest).0 == b"DONE" {
                    return Ok(());
                }
                let stderr = io.get_ref().stderr();
                let msg = stderr.trim();
                Err(std::io::Error::other(if msg.is_empty() {
                    format!("{path}: the write did not finish")
                } else {
                    format!("{path}: {}", msg.chars().take(300).collect::<String>())
                }))
            }));
        }
        match this.closing.as_mut() {
            Some(f) => f.as_mut().poll(cx),
            None => std::task::Poll::Ready(Ok(())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn touch_stamps() {
        assert_eq!(touch_stamp(0), "197001010000.00");
        assert_eq!(touch_stamp(1_700_000_000), "202311142213.20");
        assert_eq!(touch_stamp(951_782_400), "200002290000.00");
    }

    #[test]
    fn reads_status_lines() {
        assert!(matches!(status_error(b"E:NOENT", "/x"), FsError::NotFound(p) if p == "/x"));
        assert!(matches!(
            status_error(
                b"E:IO mkdir: can't create directory '/x': Permission denied",
                "/x"
            ),
            FsError::PermissionDenied(_)
        ));
        assert!(matches!(
            status_error(b"E:IO rmdir: '/x': Directory not empty", "/x"),
            FsError::Remote(m) if m.contains("Directory not empty")
        ));
        assert!(matches!(
            failed(Some(126), b"OCI runtime exec failed: exec failed: unable to start container process: exec: \"sh\": executable file not found in $PATH", "/"),
            FsError::Unsupported(_)
        ));
        assert!(matches!(
            failed(
                Some(1),
                b"Error response from daemon: No such container: web",
                "/"
            ),
            FsError::ConnectionLost(_)
        ));
    }
}

/// Runs the scripts against `sh` on this device, which is what a container's `sh` gets too.
#[cfg(all(test, unix))]
mod local_tests {
    use super::*;
    use crate::exec::LocalExec;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn fs() -> ExecFs {
        ExecFs::new(Arc::new(LocalExec::new(Vec::new(), Vec::new())))
    }

    fn tmp() -> String {
        // A counter, not the clock: tests run in parallel, and some clocks (macOS) only count
        // microseconds.
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "tw-execfs-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        // Left over from an earlier run with this process id.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        dir.to_string_lossy().into_owned()
    }

    async fn write(fs: &ExecFs, path: &str, data: &[u8], mode: WriteMode) -> Result<(), FsError> {
        let mut w = fs.open_write(path, mode).await?;
        w.write_all(data)
            .await
            .map_err(|e| FsError::Io(e.to_string()))?;
        w.shutdown().await.map_err(|e| FsError::Io(e.to_string()))
    }

    async fn read(fs: &ExecFs, path: &str, offset: u64) -> Result<Vec<u8>, FsError> {
        let mut r = fs.open_read(path, offset).await?;
        let mut v = Vec::new();
        r.read_to_end(&mut v)
            .await
            .map_err(|e| FsError::Io(e.to_string()))?;
        Ok(v)
    }

    #[tokio::test]
    async fn lists_every_kind_of_name() {
        let fs = fs();
        let d = tmp();
        for name in [
            "plain",
            "with space",
            "-dash",
            "line\nbreak",
            ".hidden",
            "..dots",
            "*",
            "it's",
        ] {
            std::fs::write(format!("{d}/{name}"), name).expect("write");
        }
        std::fs::create_dir(format!("{d}/sub")).expect("sub");
        std::os::unix::fs::symlink(format!("{d}/sub"), format!("{d}/to-sub")).expect("link");
        std::os::unix::fs::symlink("/nonexistent", format!("{d}/dangling")).expect("link");
        let mut names: Vec<(String, EntryKind, Option<EntryKind>)> = fs
            .list(&d)
            .await
            .expect("list")
            .into_iter()
            .map(|e| (e.name, e.kind, e.link_target_kind))
            .collect();
        names.sort_by(|a, b| a.0.cmp(&b.0));
        let mut want = vec![
            ("*".to_owned(), EntryKind::File, None),
            ("-dash".to_owned(), EntryKind::File, None),
            ("..dots".to_owned(), EntryKind::File, None),
            (".hidden".to_owned(), EntryKind::File, None),
            ("dangling".to_owned(), EntryKind::Symlink, None),
            ("it's".to_owned(), EntryKind::File, None),
            // `line\nbreak` is read without upsetting the others, then left out: names with
            // control characters are refused everywhere (see `validate_name`).
            ("plain".to_owned(), EntryKind::File, None),
            ("sub".to_owned(), EntryKind::Dir, None),
            (
                "to-sub".to_owned(),
                EntryKind::Symlink,
                Some(EntryKind::Dir),
            ),
            ("with space".to_owned(), EntryKind::File, None),
        ];
        want.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(names, want);
        assert!(
            fs.list(&format!("{d}/sub"))
                .await
                .expect("empty")
                .is_empty()
        );
        assert!(matches!(
            fs.list(&format!("{d}/nope")).await,
            Err(FsError::NotFound(_))
        ));
        assert!(matches!(
            fs.list(&format!("{d}/plain")).await,
            Err(FsError::NotADirectory(_))
        ));
        let _ = std::fs::remove_dir_all(d);
    }

    #[tokio::test]
    async fn reads_and_writes_files() {
        let fs = fs();
        let d = tmp();
        let p = format!("{d}/f");
        let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        write(&fs, &p, &data, WriteMode::CreateNew)
            .await
            .expect("create");
        assert!(matches!(
            write(&fs, &p, b"x", WriteMode::CreateNew).await,
            Err(FsError::AlreadyExists(_))
        ));
        assert_eq!(read(&fs, &p, 0).await.expect("read"), data);
        assert_eq!(
            read(&fs, &p, 199_990).await.expect("tail"),
            &data[199_990..]
        );
        let e = fs.stat(&p).await.expect("stat");
        assert_eq!(e.size, 200_000);
        assert_eq!(e.kind, EntryKind::File);
        write(&fs, &p, b"short", WriteMode::Truncate)
            .await
            .expect("truncate");
        assert_eq!(read(&fs, &p, 0).await.expect("read"), b"short");
        write(&fs, &p, b"ER", WriteMode::Resume { offset: 3 })
            .await
            .expect("resume");
        assert_eq!(std::fs::read(&p).expect("file"), b"shoER");
        assert!(matches!(
            read(&fs, &format!("{d}/missing"), 0).await,
            Err(FsError::NotFound(_))
        ));
        assert!(matches!(
            read(&fs, &d, 0).await,
            Err(FsError::IsADirectory(_))
        ));
        let _ = std::fs::remove_dir_all(d);
    }

    #[tokio::test]
    async fn changes_files() {
        let fs = fs();
        let d = tmp();
        let sub = format!("{d}/a dir");
        fs.mkdir(&sub).await.expect("mkdir");
        assert!(matches!(
            fs.mkdir(&sub).await,
            Err(FsError::AlreadyExists(_))
        ));
        assert!(matches!(
            fs.mkdir(&format!("{d}/no/such")).await,
            Err(FsError::NotFound(_))
        ));
        let f = format!("{sub}/f");
        write(&fs, &f, b"1", WriteMode::Truncate)
            .await
            .expect("write");
        assert!(matches!(fs.remove_dir(&sub).await, Err(FsError::Remote(_))));
        fs.chmod(&f, 0o600).await.expect("chmod");
        assert_eq!(fs.lstat(&f).await.expect("lstat").permissions, Some(0o600));
        let t = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs.set_times(&f, t, None).await.expect("touch");
        assert_eq!(fs.stat(&f).await.expect("stat").modified, Some(t));
        let g = format!("{sub}/g");
        write(&fs, &g, b"2", WriteMode::Truncate)
            .await
            .expect("write");
        assert!(matches!(
            fs.rename(&f, &g).await,
            Err(FsError::AlreadyExists(_))
        ));
        fs.rename_replace(&f, &g).await.expect("replace");
        assert!(matches!(
            fs.rename_replace(&g, &sub).await,
            Err(FsError::IsADirectory(_))
        ));
        let link = format!("{d}/l");
        std::os::unix::fs::symlink(&sub, &link).expect("link");
        assert_eq!(fs.read_link(&link).await.expect("readlink"), sub);
        assert_eq!(
            fs.lstat(&link).await.expect("lstat").kind,
            EntryKind::Symlink
        );
        assert_eq!(fs.stat(&link).await.expect("stat").kind, EntryKind::Dir);
        assert_eq!(
            fs.canonicalize(&format!("{link}/../l"))
                .await
                .expect("canonical"),
            std::fs::canonicalize(&d)
                .expect("real")
                .join("l")
                .canonicalize()
                .expect("real")
                .to_string_lossy()
        );
        // The link goes, what it points to stays.
        let stats = fs
            .remove_dir_recursive(&link, RemoveLimits::default())
            .await
            .expect("rm link");
        assert_eq!(stats.files, 1);
        assert!(std::path::Path::new(&g).exists());
        let stats = fs
            .remove_dir_recursive(&sub, RemoveLimits::default())
            .await
            .expect("rm");
        assert_eq!((stats.files, stats.dirs), (1, 1));
        assert!(!std::path::Path::new(&sub).exists());
        assert!(matches!(
            fs.remove_dir_recursive("/", RemoveLimits::default()).await,
            Err(FsError::Remote(_))
        ));
        assert!(fs.disk_usage(&d).await.expect("df").is_some());
        assert!(fs.home().await.expect("home").starts_with('/'));
        let _ = std::fs::remove_dir_all(d);
    }
}
