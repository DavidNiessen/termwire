// SPDX-License-Identifier: GPL-3.0-or-later
//! The Git smart protocol (version 0, as spoken by every Git server over SSH) on top of any
//! byte stream to `git-upload-pack` / `git-receive-pack`.
//!
//! [`SmartTransport`] implements [`GitTransport`]; how the service is reached is left to a
//! [`GitConnector`]: the app runs the command on an SSH exec channel of its own SSH engine
//! ([`SshRemote::command`] builds the command line), tests run `git upload-pack` locally.
//!
//! * **Fetch**: read the ref advertisement; if the remote branch is unknown locally, send
//!   one `want` plus `have`s for the local branch history and `done`, then receive the pack
//!   (side-band-64k when offered) and index it with `gix-pack`. Thin packs are never
//!   requested, so the pack is self-contained.
//! * **Push**: read the advertisement; if the remote branch is not at the expected value
//!   anymore, stop (`Ok(false)`). Otherwise send `<old> <new> <ref>` with `report-status`
//!   and a pack of every object the remote lacks. `git-receive-pack` performs the update
//!   as a compare-and-swap on `<old>`, so a concurrent push is detected even if it happens
//!   after the advertisement: the update is reported as `ng`, and a second look at the
//!   remote ref tells a lost race (`Ok(false)`) from a real rejection (an error).

use super::pack::{MAX_PACK, missing_objects, store_pack, write_pack};
use super::pktline::{self, Packet};
use super::{GitTransport, blocking, git_err, open_repo, tip};
use crate::error::SyncError;
use async_trait::async_trait;
use gix::ObjectId;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::path::Path;
use std::time::Duration;
use tokio::io::{
    AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, ReadHalf,
    WriteHalf,
};

/// Most `have` lines sent while fetching.
const MAX_HAVES: usize = 256;
/// Most refs (lines) accepted in an advertisement or a push report.
const MAX_REFS: usize = 10_000;
/// Most bytes accepted in an advertisement or a push report.
const MAX_LISTING_BYTES: usize = 8 << 20;
/// Time allowed for the advertisement, and for a whole fetch or push.
const ADVERTISEMENT_TIMEOUT: Duration = Duration::from_secs(120);
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const ZERO_ID: &str = "0000000000000000000000000000000000000000";

/// The two Git services used by sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GitService {
    /// `git-upload-pack` (fetch).
    UploadPack,
    /// `git-receive-pack` (push).
    ReceivePack,
}

impl GitService {
    /// The program name, e.g. `git-upload-pack`.
    #[must_use]
    pub fn program(self) -> &'static str {
        match self {
            Self::UploadPack => "git-upload-pack",
            Self::ReceivePack => "git-receive-pack",
        }
    }
}

/// A byte stream to a running Git service (its stdin and stdout).
pub trait ServiceIo: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> ServiceIo for T {}

/// A connection to a Git service, returned by a [`GitConnector`].
pub struct ServiceConnection {
    io: Box<dyn ServiceIo>,
    stderr: Box<dyn Fn() -> String + Send + Sync>,
}

impl fmt::Debug for ServiceConnection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServiceConnection").finish_non_exhaustive()
    }
}

impl ServiceConnection {
    /// Wraps the service's stdin/stdout.
    pub fn new(io: impl ServiceIo + 'static) -> Self {
        Self {
            io: Box::new(io),
            stderr: Box::new(String::new),
        }
    }

    /// Adds a source of the service's stderr, which is quoted in protocol errors (servers
    /// explain refusals there, e.g. "Repository not found").
    #[must_use]
    pub fn with_stderr(mut self, stderr: impl Fn() -> String + Send + Sync + 'static) -> Self {
        self.stderr = Box::new(stderr);
        self
    }
}

/// Starts a Git service on the remote. See the module docs.
#[async_trait]
pub trait GitConnector: Send + Sync {
    async fn connect(&self, service: GitService) -> Result<ServiceConnection, SyncError>;
}

/// [`GitTransport`] speaking the smart protocol through a [`GitConnector`].
#[derive(Debug, Clone)]
pub struct SmartTransport<C> {
    connector: C,
}

impl<C: GitConnector> SmartTransport<C> {
    pub fn new(connector: C) -> Self {
        Self { connector }
    }

    #[must_use]
    pub fn connector(&self) -> &C {
        &self.connector
    }

    async fn open(&self, service: GitService) -> Result<Session, SyncError> {
        let conn = self.connector.connect(service).await?;
        let (read, write) = tokio::io::split(conn.io);
        Ok(Session {
            reader: Reader {
                read: BufReader::with_capacity(64 * 1024, read),
                stderr: conn.stderr,
            },
            write,
        })
    }

    /// The current value of `refname` on the remote, from a fresh advertisement.
    async fn remote_ref(&self, refname: &str) -> Result<Option<ObjectId>, SyncError> {
        let mut s = self.open(GitService::ReceivePack).await?;
        let adv = s.advertisement().await?;
        s.finish().await;
        Ok(adv.refs.get(refname).copied())
    }
}

/// An SSH Git remote: `[user@]host:path` (scp-like) or `ssh://[user@]host[:port]/path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshRemote {
    pub user: Option<String>,
    pub host: String,
    pub port: Option<u16>,
    /// Repository path as passed to the service (relative paths are relative to the
    /// remote user's home directory, like with `git`).
    pub path: String,
}

fn bad_remote(msg: &str) -> SyncError {
    SyncError::Unsupported(format!(
        "{msg}; Git sync needs an SSH remote such as git@github.com:me/vault.git or \
         ssh://git@example.com:2222/srv/vault.git"
    ))
}

fn split_user(authority: &str) -> (Option<&str>, &str) {
    match authority.rfind('@') {
        Some(i) => (Some(&authority[..i]), &authority[i + 1..]),
        None => (None, authority),
    }
}

impl SshRemote {
    /// Parses a remote. Local paths, `file://`, `https://` and `git://` remotes are refused.
    pub fn parse(remote: &str) -> Result<Self, SyncError> {
        let remote = remote.trim();
        let (user, host, port, path) = if let Some((scheme, rest)) = remote.split_once("://") {
            if !matches!(
                scheme.to_ascii_lowercase().as_str(),
                "ssh" | "git+ssh" | "ssh+git"
            ) {
                return Err(bad_remote(&format!(
                    "{scheme}:// remotes are not supported"
                )));
            }
            let (authority, path) = rest.find('/').map_or((rest, ""), |i| rest.split_at(i));
            let (user, hostport) = split_user(authority);
            let (host, port) = if let Some(v6) = hostport.strip_prefix('[') {
                let (h, after) = v6
                    .split_once(']')
                    .ok_or_else(|| bad_remote("unbalanced brackets in the host"))?;
                if after.is_empty() {
                    (h, None)
                } else {
                    // `[::1]junk` must not silently become host `::1`.
                    let port = after
                        .strip_prefix(':')
                        .ok_or_else(|| bad_remote("unexpected characters after the host"))?;
                    (h, Some(port))
                }
            } else {
                match hostport.rsplit_once(':') {
                    Some((h, p)) => (h, Some(p)),
                    None => (hostport, None),
                }
            };
            let port = match port {
                None | Some("") => None,
                Some(p) => Some(
                    p.parse::<u16>()
                        .ok()
                        .filter(|p| *p > 0)
                        .ok_or_else(|| bad_remote("invalid port"))?,
                ),
            };
            // `ssh://host/~user/repo` means `~user/repo`, as in git.
            let path = path
                .strip_prefix("/~")
                .map_or_else(|| path.to_owned(), |p| format!("~{p}"));
            (user, host, port, path)
        } else {
            // scp-like syntax: the first colon not inside brackets ends the host.
            let (user, rest) = match remote.find(['@', ':', '/']) {
                Some(i) if remote.as_bytes()[i] == b'@' => (Some(&remote[..i]), &remote[i + 1..]),
                _ => (None, remote),
            };
            let (host, path) = if let Some(v6) = rest.strip_prefix('[') {
                let (h, after) = v6
                    .split_once("]:")
                    .ok_or_else(|| bad_remote("expected [host]:path"))?;
                (h, after)
            } else {
                let colon = rest
                    .find(':')
                    .filter(|c| !rest[..*c].contains('/'))
                    .ok_or_else(|| bad_remote("local paths are not supported"))?;
                (&rest[..colon], &rest[colon + 1..])
            };
            // `C:\repo` is a Windows path, not host `C`.
            if host.len() == 1 && host.as_bytes()[0].is_ascii_alphabetic() {
                return Err(bad_remote("local paths are not supported"));
            }
            (user, host, None, path.to_owned())
        };
        let printable = |s: &str| !s.chars().any(|c| c.is_control() || c.is_whitespace());
        if host.is_empty() || host.starts_with('-') || !printable(host) {
            return Err(bad_remote("invalid host"));
        }
        if let Some(u) = user
            && (u.is_empty() || u.starts_with('-') || !printable(u))
        {
            return Err(bad_remote("invalid user name"));
        }
        if path.is_empty() || path == "/" || path.chars().any(char::is_control) {
            return Err(bad_remote("missing repository path"));
        }
        Ok(Self {
            user: user.map(str::to_owned),
            host: host.to_owned(),
            port,
            path,
        })
    }

    /// The exec command starting `service` for this repository, with the path quoted for a
    /// POSIX shell the way `git` quotes it (`git-upload-pack 'me/vault.git'`).
    #[must_use]
    pub fn command(&self, service: GitService) -> String {
        let mut quoted = String::with_capacity(self.path.len() + 2);
        quoted.push('\'');
        for c in self.path.chars() {
            match c {
                '\'' => quoted.push_str("'\\''"),
                '!' => quoted.push_str("'\\!'"),
                c => quoted.push(c),
            }
        }
        quoted.push('\'');
        format!("{} {quoted}", service.program())
    }
}

/// Refs and capabilities sent by the service when the connection starts.
#[derive(Debug, Default)]
pub(super) struct Advertisement {
    refs: HashMap<String, ObjectId>,
    caps: Vec<String>,
}

impl Advertisement {
    fn has(&self, cap: &str) -> bool {
        self.caps.iter().any(|c| c == cap)
    }

    /// The subset of `wanted` the server offers, plus our agent string if it sends one.
    fn request(&self, wanted: &[&str]) -> Vec<String> {
        let mut out: Vec<String> = wanted
            .iter()
            .filter(|w| self.has(w))
            .map(|w| (*w).to_owned())
            .collect();
        if self.caps.iter().any(|c| c.starts_with("agent=")) {
            out.push(concat!("agent=termwire/", env!("CARGO_PKG_VERSION")).to_owned());
        }
        out
    }

    fn check_object_format(&self) -> Result<(), SyncError> {
        match self
            .caps
            .iter()
            .find_map(|c| c.strip_prefix("object-format="))
        {
            None | Some("sha1") => Ok(()),
            Some(other) => Err(SyncError::Unsupported(format!(
                "git repositories using {other} object ids"
            ))),
        }
    }
}

fn proto(msg: impl fmt::Display) -> SyncError {
    SyncError::Backend(format!("git protocol: {msg}"))
}

/// Parses one advertisement line: `<oid> <refname>[\0<capabilities>]`.
fn parse_ref_line(adv: &mut Advertisement, data: &[u8], first: bool) -> Result<(), SyncError> {
    let data = pktline::trim(data);
    let (refpart, caps) = match data.iter().position(|b| *b == 0) {
        Some(i) => (&data[..i], Some(&data[i + 1..])),
        None => (data, None),
    };
    if let Some(caps) = caps {
        if !first {
            return Err(proto("capabilities after the first ref"));
        }
        adv.caps = String::from_utf8_lossy(caps)
            .split(' ')
            .filter(|c| !c.is_empty())
            .map(str::to_owned)
            .collect();
    }
    let text = std::str::from_utf8(refpart).map_err(|_| proto("non-UTF-8 ref"))?;
    if text.starts_with("shallow ") {
        return Ok(());
    }
    let (oid, name) = text
        .split_once(' ')
        .ok_or_else(|| proto(format!("malformed ref line {text:?}")))?;
    let oid = ObjectId::from_hex(oid.as_bytes()).map_err(|_| proto("malformed object id"))?;
    // Peeled tags and the placeholder of an empty repository (`capabilities^{}`).
    if name.ends_with("^{}") || oid.is_null() {
        return Ok(());
    }
    adv.refs.insert(name.to_owned(), oid);
    Ok(())
}

/// Parses the `report-status` lines after a push into the result for `refname`:
/// `Ok(None)` if it was updated, `Ok(Some(reason))` if it was refused.
pub(super) fn parse_report(lines: &[Vec<u8>], refname: &str) -> Result<Option<String>, SyncError> {
    let mut lines = lines
        .iter()
        .map(|l| String::from_utf8_lossy(pktline::trim(l)).into_owned());
    match lines.next() {
        Some(l) if l == "unpack ok" => {}
        Some(l) => {
            let reason = l.strip_prefix("unpack ").unwrap_or(&l).to_owned();
            return Err(SyncError::Backend(format!(
                "git remote could not store the pushed objects: {reason}"
            )));
        }
        None => return Err(proto("empty push report")),
    }
    for l in lines {
        if let Some(name) = l.strip_prefix("ok ")
            && name == refname
        {
            return Ok(None);
        }
        if let Some(rest) = l.strip_prefix("ng ") {
            let (name, reason) = rest.split_once(' ').unwrap_or((rest, "rejected"));
            if name == refname {
                return Ok(Some(reason.to_owned()));
            }
        }
    }
    Err(proto(format!("the push report does not mention {refname}")))
}

/// The read side of a running service.
pub(super) struct Reader {
    read: BufReader<ReadHalf<Box<dyn ServiceIo>>>,
    stderr: Box<dyn Fn() -> String + Send + Sync>,
}

/// One running service.
struct Session {
    reader: Reader,
    write: WriteHalf<Box<dyn ServiceIo>>,
}

impl Reader {
    /// A reader over a canned response (the fuzz targets feed it arbitrary bytes).
    #[cfg(any(test, feature = "fuzzing"))]
    pub(super) fn from_bytes(data: Vec<u8>) -> Self {
        let io: Box<dyn ServiceIo> = Box::new(std::io::Cursor::new(data));
        let (read, _write) = tokio::io::split(io);
        Self {
            read: BufReader::new(read),
            stderr: Box::new(String::new),
        }
    }

    /// Adds what the remote printed on stderr to `e`.
    fn explain(&self, e: SyncError) -> SyncError {
        let stderr = (self.stderr)();
        let stderr = stderr.trim();
        if stderr.is_empty() {
            return e;
        }
        let first: String = stderr.lines().take(5).collect::<Vec<_>>().join(" ");
        match e {
            SyncError::Backend(m) => SyncError::Backend(format!("{m} (remote: {first})")),
            other => other,
        }
    }

    async fn packet(&mut self) -> Result<Packet, SyncError> {
        match pktline::read(&mut self.read).await {
            Ok(Some(p)) => Ok(p),
            Ok(None) => Err(self.explain(proto("the remote closed the connection"))),
            Err(e) => Err(self.explain(e)),
        }
    }

    pub(super) async fn advertisement(&mut self) -> Result<Advertisement, SyncError> {
        let mut adv = Advertisement::default();
        let mut first = true;
        let (mut lines, mut bytes) = (0usize, 0usize);
        loop {
            match self.packet().await? {
                Packet::Flush => break,
                Packet::Data(d) => {
                    lines += 1;
                    bytes += d.len();
                    if lines > MAX_REFS || bytes > MAX_LISTING_BYTES {
                        return Err(proto("the remote advertised too many refs"));
                    }
                    if first && pktline::trim(&d) == b"version 1" {
                        continue;
                    }
                    parse_ref_line(&mut adv, &d, first)?;
                    first = false;
                }
            }
        }
        adv.check_object_format()?;
        Ok(adv)
    }

    /// Reads side-band data until the closing flush: band 1 is returned, band 2 (progress)
    /// is dropped, band 3 is a fatal error. With `after_negotiation`, fetch negotiation
    /// replies before the first band packet are skipped.
    pub(super) async fn sideband(
        &mut self,
        limit: usize,
        after_negotiation: bool,
    ) -> Result<Vec<u8>, SyncError> {
        let mut negotiating = after_negotiation;
        let mut out = Vec::new();
        loop {
            let data = match pktline::read(&mut self.read).await {
                Ok(Some(Packet::Flush)) => return Ok(out),
                // Some servers just close the stream after the last band-1 packet.
                Ok(None) if !out.is_empty() => return Ok(out),
                Ok(None) => return Err(self.explain(proto("the remote closed the connection"))),
                Ok(Some(Packet::Data(d))) => d,
                Err(e) => return Err(self.explain(e)),
            };
            if negotiating && is_negotiation(&data) {
                continue;
            }
            negotiating = false;
            match data.split_first() {
                Some((1, payload)) => {
                    if out.len() + payload.len() > limit {
                        return Err(SyncError::Backend(
                            "git: the remote sent too much data".into(),
                        ));
                    }
                    out.extend_from_slice(payload);
                }
                Some((2, _)) => {}
                Some((3, msg)) => {
                    return Err(SyncError::Backend(format!(
                        "git remote: {}",
                        String::from_utf8_lossy(msg).trim()
                    )));
                }
                _ => {
                    return Err(proto(format!(
                        "invalid side-band packet {:?}",
                        String::from_utf8_lossy(&data[..data.len().min(40)])
                    )));
                }
            }
        }
    }

    /// Reads the fetch negotiation replies and then the raw pack data (up to `limit`
    /// bytes) that follows them without side-band.
    pub(super) async fn raw_pack(&mut self, limit: usize) -> Result<Vec<u8>, SyncError> {
        loop {
            let next = self.read.fill_buf().await?;
            if next.first() == Some(&b'P') {
                break; // "PACK": raw pack data follows.
            }
            match self.packet().await? {
                Packet::Data(d) if is_negotiation(&d) => {}
                other => {
                    return Err(proto(format!("unexpected negotiation reply {other:?}")));
                }
            }
        }
        let mut pack = Vec::new();
        (&mut self.read)
            .take(limit as u64 + 1)
            .read_to_end(&mut pack)
            .await?;
        if pack.len() > limit {
            return Err(SyncError::Backend(
                "git: the remote sent too much data".into(),
            ));
        }
        Ok(pack)
    }

    /// Reads the `report-status` packets of a push (nested in band 1 with side-band).
    pub(super) async fn report(&mut self, sideband: bool) -> Result<Vec<Vec<u8>>, SyncError> {
        let mut lines = Vec::new();
        if sideband {
            for p in pktline::parse_all(&self.sideband(1 << 20, false).await?)? {
                match p {
                    Packet::Data(d) => lines.push(d),
                    Packet::Flush => break,
                }
            }
        } else {
            let mut bytes = 0usize;
            while let Packet::Data(d) = self.packet().await? {
                bytes += d.len();
                if lines.len() >= MAX_REFS || bytes > MAX_LISTING_BYTES {
                    return Err(proto("the push report is too long"));
                }
                lines.push(d);
            }
        }
        Ok(lines)
    }
}

impl Session {
    /// Reads the advertisement, which every server sends at once.
    async fn advertisement(&mut self) -> Result<Advertisement, SyncError> {
        tokio::time::timeout(ADVERTISEMENT_TIMEOUT, self.reader.advertisement())
            .await
            .map_err(|_| proto("no ref advertisement from the remote in time"))?
    }

    async fn send(&mut self, data: &[u8]) -> Result<(), SyncError> {
        let res = async {
            self.write.write_all(data).await?;
            self.write.flush().await
        }
        .await;
        res.map_err(|e| self.reader.explain(proto(format!("sending failed: {e}"))))
    }

    /// Ends the conversation without a request (a flush packet) and closes our side.
    async fn finish(mut self) {
        let _ = self.write.write_all(b"0000").await;
        let _ = self.write.shutdown().await;
    }
}

/// `ACK`/`NAK`/`shallow` lines of the fetch negotiation (never confused with side-band
/// packets, which start with a band byte 1-3).
fn is_negotiation(data: &[u8]) -> bool {
    [&b"ACK "[..], b"NAK", b"shallow ", b"unshallow "]
        .iter()
        .any(|p| data.starts_with(p))
}

/// Local history offered as `have`s: the branch tip and its ancestors, newest first.
fn haves(path: &Path, refname: &str) -> Result<Vec<ObjectId>, SyncError> {
    let repo = open_repo(path)?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut queue: VecDeque<ObjectId> = tip(&repo, refname)?.into_iter().collect();
    while let Some(id) = queue.pop_front() {
        if out.len() >= MAX_HAVES {
            break;
        }
        if !seen.insert(id) {
            continue;
        }
        out.push(id);
        let c = repo.find_commit(id).map_err(git_err)?;
        queue.extend(c.parent_ids().map(gix::Id::detach));
    }
    Ok(out)
}

fn parse_id(hex: &str) -> Result<ObjectId, SyncError> {
    ObjectId::from_hex(hex.as_bytes()).map_err(git_err)
}

/// Bounds a whole fetch or push, so that a stalling remote cannot hold up sync forever.
async fn exchange<T>(
    what: &str,
    f: impl Future<Output = Result<T, SyncError>>,
) -> Result<T, SyncError> {
    tokio::time::timeout(EXCHANGE_TIMEOUT, f)
        .await
        .map_err(|_| SyncError::Backend(format!("git: the {what} did not finish in time")))?
}

#[async_trait]
impl<C: GitConnector> GitTransport for SmartTransport<C> {
    async fn fetch(&self, repo: &Path, refname: &str) -> Result<Option<String>, SyncError> {
        exchange("fetch", self.fetch_inner(repo, refname)).await
    }

    async fn push(
        &self,
        repo: &Path,
        refname: &str,
        expected: Option<&str>,
        new: &str,
    ) -> Result<bool, SyncError> {
        exchange("push", self.push_inner(repo, refname, expected, new)).await
    }
}

impl<C: GitConnector> SmartTransport<C> {
    async fn fetch_inner(&self, repo: &Path, refname: &str) -> Result<Option<String>, SyncError> {
        let mut s = self.open(GitService::UploadPack).await?;
        let adv = s.advertisement().await?;
        let Some(remote) = adv.refs.get(refname).copied() else {
            s.finish().await;
            return Ok(None);
        };
        let (path, name) = (repo.to_owned(), refname.to_owned());
        let local = blocking(move || {
            let repo = open_repo(&path)?;
            // Objects only enter the local database as complete packs or local commits,
            // so having the tip means having its whole history.
            if repo.has_object(remote) {
                Ok(None)
            } else {
                drop(repo);
                haves(&path, &name).map(Some)
            }
        })
        .await?;
        let Some(haves) = local else {
            s.finish().await;
            return Ok(Some(remote.to_string()));
        };
        let caps = adv.request(&["side-band-64k", "ofs-delta", "no-progress"]);
        let sideband = caps.iter().any(|c| c == "side-band-64k");
        let mut out = Vec::new();
        pktline::line(&mut out, &format!("want {remote} {}", caps.join(" ")))?;
        pktline::flush(&mut out);
        for h in &haves {
            pktline::line(&mut out, &format!("have {h}"))?;
        }
        pktline::line(&mut out, "done")?;
        s.send(&out).await?;
        // The negotiation replies (`ACK <id>` for the first common commit, then a final
        // `ACK`/`NAK`; how many depends on the server version) precede the pack.
        let pack = if sideband {
            s.reader.sideband(MAX_PACK, true).await?
        } else {
            s.reader.raw_pack(MAX_PACK).await?
        };
        let _ = s.write.shutdown().await;
        let path = repo.to_owned();
        blocking(move || {
            store_pack(&path, &pack)?;
            if open_repo(&path)?.has_object(remote) {
                Ok(())
            } else {
                Err(SyncError::Backend(
                    "git: the remote did not send the requested objects".into(),
                ))
            }
        })
        .await?;
        Ok(Some(remote.to_string()))
    }

    async fn push_inner(
        &self,
        repo: &Path,
        refname: &str,
        expected: Option<&str>,
        new: &str,
    ) -> Result<bool, SyncError> {
        let expected = expected.map(parse_id).transpose()?;
        let new = parse_id(new)?;
        let mut s = self.open(GitService::ReceivePack).await?;
        let adv = s.advertisement().await?;
        if !adv.has("report-status") {
            s.finish().await;
            return Err(SyncError::Unsupported(
                "git remotes without report-status".into(),
            ));
        }
        if adv.refs.get(refname).copied() != expected {
            s.finish().await;
            return Ok(false);
        }
        let tips: Vec<ObjectId> = adv.refs.values().copied().collect();
        let path = repo.to_owned();
        let pack = blocking(move || {
            let repo = open_repo(&path)?;
            write_pack(&repo, &missing_objects(&repo, new, &tips)?)
        })
        .await?;
        let caps = adv.request(&["report-status", "side-band-64k", "quiet"]);
        let sideband = caps.iter().any(|c| c == "side-band-64k");
        let old = expected.map_or_else(|| ZERO_ID.to_owned(), |e| e.to_string());
        let mut head = Vec::new();
        pktline::encode(
            &mut head,
            format!("{old} {new} {refname}\0{}\n", caps.join(" ")).as_bytes(),
        )?;
        pktline::flush(&mut head);
        // Send and read concurrently: the server may talk (side-band) while it receives.
        let Session {
            mut reader,
            mut write,
        } = s;
        let sending = async {
            write.write_all(&head).await?;
            write.write_all(&pack).await?;
            write.flush().await
        };
        // A send error surfaces as a failed report (the server closes the stream).
        let (_, report) = tokio::join!(sending, reader.report(sideband));
        let _ = write.shutdown().await;
        match parse_report(&report?, refname)? {
            None => Ok(true),
            Some(reason) => {
                // Lost a race against another device, or refused for another reason?
                if self.remote_ref(refname).await? == expected {
                    Err(SyncError::Backend(format!(
                        "git remote refused to update {refname}: {reason}"
                    )))
                } else {
                    Ok(false)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn remote(user: Option<&str>, host: &str, port: Option<u16>, path: &str) -> SshRemote {
        SshRemote {
            user: user.map(str::to_owned),
            host: host.to_owned(),
            port,
            path: path.to_owned(),
        }
    }

    #[test]
    fn parses_ssh_remotes() {
        let cases = [
            (
                "git@github.com:me/vault.git",
                remote(Some("git"), "github.com", None, "me/vault.git"),
            ),
            (" host:repo ", remote(None, "host", None, "repo")),
            (
                "ssh://git@example.com:2222/srv/vault.git",
                remote(Some("git"), "example.com", Some(2222), "/srv/vault.git"),
            ),
            (
                "ssh://example.com/~alice/vault",
                remote(None, "example.com", None, "~alice/vault"),
            ),
            (
                "git+ssh://u@[2001:db8::1]:22/r.git",
                remote(Some("u"), "2001:db8::1", Some(22), "/r.git"),
            ),
            ("u@[::1]:r.git", remote(Some("u"), "::1", None, "r.git")),
            (
                "me@host:/abs/path.git",
                remote(Some("me"), "host", None, "/abs/path.git"),
            ),
        ];
        for (input, want) in cases {
            assert_eq!(SshRemote::parse(input).unwrap(), want, "{input}");
        }
        for bad in [
            "https://github.com/me/vault.git",
            "file:///tmp/x",
            "/srv/vault.git",
            "./vault",
            "C:\\vault",
            "C:/vault",
            "host:",
            "ssh://host",
            "ssh://host/",
            "ssh://host:0/x",
            "ssh://host:99999/x",
            "-oProxyCommand=x:repo",
            "@host:repo",
            "ho st:repo",
            "u@[::1:repo",
            "ssh://[::1]x/r.git",
            "ssh://[::1]x:22/r.git",
        ] {
            assert!(SshRemote::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn quotes_paths_like_git() {
        let r = remote(None, "h", None, "me/it's!.git");
        assert_eq!(
            r.command(GitService::UploadPack),
            "git-upload-pack 'me/it'\\''s'\\!'.git'"
        );
        assert_eq!(
            remote(None, "h", None, "a b").command(GitService::ReceivePack),
            "git-receive-pack 'a b'"
        );
    }

    #[test]
    fn parses_advertisements() {
        let id = "1111111111111111111111111111111111111111";
        let mut adv = Advertisement::default();
        parse_ref_line(
            &mut adv,
            format!("{id} HEAD\0multi_ack side-band-64k agent=git/2.47 object-format=sha1\n")
                .as_bytes(),
            true,
        )
        .unwrap();
        parse_ref_line(
            &mut adv,
            format!("{id} refs/heads/main\n").as_bytes(),
            false,
        )
        .unwrap();
        parse_ref_line(
            &mut adv,
            format!("{id} refs/tags/v1^{{}}\n").as_bytes(),
            false,
        )
        .unwrap();
        assert!(parse_ref_line(&mut adv, b"x refs/heads/y\n", false).is_err());
        assert!(parse_ref_line(&mut adv, format!("{id} a\0caps").as_bytes(), false).is_err());
        assert_eq!(adv.refs.len(), 2);
        assert!(adv.has("side-band-64k"));
        adv.check_object_format().unwrap();
        let req = adv.request(&["side-band-64k", "ofs-delta"]);
        assert_eq!(req.len(), 2);
        assert_eq!(req[0], "side-band-64k");
        assert!(req[1].starts_with("agent=termwire/"));

        // An empty repository only advertises its capabilities.
        let mut empty = Advertisement::default();
        parse_ref_line(
            &mut empty,
            format!("{ZERO_ID} capabilities^{{}}\0report-status object-format=sha256\n").as_bytes(),
            true,
        )
        .unwrap();
        assert!(empty.refs.is_empty());
        assert!(empty.has("report-status"));
        assert!(empty.request(&["quiet"]).is_empty());
        assert!(matches!(
            empty.check_object_format(),
            Err(SyncError::Unsupported(_))
        ));
    }

    fn packets(lines: impl Iterator<Item = String>) -> Vec<u8> {
        let mut out = Vec::new();
        for l in lines {
            pktline::line(&mut out, &l).unwrap();
        }
        pktline::flush(&mut out);
        out
    }

    #[tokio::test]
    async fn advertisements_and_reports_are_bounded() {
        let id = "1111111111111111111111111111111111111111";
        let refs = |n: usize| (0..n).map(move |i| format!("{id} refs/heads/b{i}"));
        let mut r = Reader::from_bytes(packets(refs(MAX_REFS)));
        assert_eq!(r.advertisement().await.unwrap().refs.len(), MAX_REFS);
        let mut r = Reader::from_bytes(packets(refs(MAX_REFS + 1)));
        assert!(r.advertisement().await.is_err());
        let long = (0..200).map(|_| format!("{id} refs/heads/{}", "x".repeat(60_000)));
        let mut r = Reader::from_bytes(packets(long));
        assert!(r.advertisement().await.is_err());

        let ok = || std::iter::once("unpack ok".to_owned());
        let mut r = Reader::from_bytes(packets(ok().chain(refs(10))));
        assert_eq!(r.report(false).await.unwrap().len(), 11);
        let mut r = Reader::from_bytes(packets(ok().chain(refs(MAX_REFS))));
        assert!(r.report(false).await.is_err());
    }

    #[test]
    fn parses_push_reports() {
        let lines = |l: &[&str]| -> Vec<Vec<u8>> {
            l.iter().map(|s| format!("{s}\n").into_bytes()).collect()
        };
        let r = "refs/heads/termwire-sync";
        assert_eq!(
            parse_report(&lines(&["unpack ok", &format!("ok {r}")]), r).unwrap(),
            None
        );
        assert_eq!(
            parse_report(&lines(&["unpack ok", &format!("ng {r} failed to lock")]), r).unwrap(),
            Some("failed to lock".into())
        );
        assert!(parse_report(&lines(&["unpack index-pack failed"]), r).is_err());
        assert!(parse_report(&lines(&["unpack ok", "ok refs/heads/other"]), r).is_err());
        assert!(parse_report(&[], r).is_err());
    }
}
