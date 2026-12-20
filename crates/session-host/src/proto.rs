// SPDX-License-Identifier: GPL-3.0-or-later
//! The wire protocol between the app and a session host.
//!
//! Every message is one frame: a 4-byte big-endian length, then that many bytes, the first of
//! which is the message [`Kind`]. Terminal data (input and output) is binary: the 16-byte
//! session id, then the bytes. Everything else is a small JSON document, so either side can add
//! fields without breaking the other.
//!
//! A connection starts with [`Hello`] from the client, which carries the access token and the
//! range of protocol versions the client speaks; the host answers [`Welcome`] with the version
//! both use, or [`Refused`] and closes the connection. Nothing else is read before that.
//!
//! Sizes are bounded on both sides ([`MAX_FRAME`], [`MAX_CONTROL`], the limits in
//! [`CreateSpec::check`]); a frame over its limit ends the connection.

use serde::{Deserialize, Serialize};
use std::fmt;

/// The protocol version this build speaks best.
pub const PROTOCOL_VERSION: u16 = 3;
/// The oldest protocol version this build still speaks.
pub const MIN_PROTOCOL_VERSION: u16 = 1;

/// Largest frame (kind byte and payload), in bytes.
pub const MAX_FRAME: usize = 1024 * 1024;
/// Largest JSON payload, in bytes.
pub const MAX_CONTROL: usize = 256 * 1024;
/// Largest piece of terminal data in one frame, in bytes (larger output is split).
pub const MAX_DATA: usize = 64 * 1024;

/// Most sessions one host runs.
pub const MAX_SESSIONS: usize = 64;
/// Most bytes of a session's opaque metadata (see [`CreateSpec::meta`]).
pub const MAX_META: usize = 8 * 1024;
const MAX_ARGS: usize = 256;
const MAX_ENV: usize = 4096;
const MAX_STRING: usize = 32 * 1024;
const MAX_ENV_TOTAL: usize = 512 * 1024;
const MAX_NONCE: usize = 128;
/// Largest terminal size, in rows or columns (as the app allows).
pub const MAX_SIZE: u16 = 1000;

/// What a frame holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    Hello = 0x01,
    Welcome = 0x02,
    Refused = 0x03,
    Request = 0x10,
    Reply = 0x11,
    Event = 0x12,
    Input = 0x20,
    Output = 0x21,
}

impl Kind {
    fn from_byte(b: u8) -> Option<Self> {
        Some(match b {
            0x01 => Self::Hello,
            0x02 => Self::Welcome,
            0x03 => Self::Refused,
            0x10 => Self::Request,
            0x11 => Self::Reply,
            0x12 => Self::Event,
            0x20 => Self::Input,
            0x21 => Self::Output,
            _ => return None,
        })
    }
}

/// A session's id: 16 random bytes, written as 32 lowercase hex digits.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SessionId(pub [u8; 16]);

impl SessionId {
    /// A new random id; `None` without randomness.
    pub fn random() -> Option<Self> {
        let mut b = [0u8; 16];
        getrandom::fill(&mut b).ok()?;
        Some(Self(b))
    }

    /// Parses 32 hex digits (either case).
    pub fn parse(s: &str) -> Option<Self> {
        let s = s.as_bytes();
        if s.len() != 32 {
            return None;
        }
        let mut out = [0u8; 16];
        for (i, pair) in s.chunks_exact(2).enumerate() {
            let hi = hex_value(pair[0])?;
            let lo = hex_value(pair[1])?;
            out[i] = (hi << 4) | lo;
        }
        Some(Self(out))
    }
}

fn hex_value(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for b in self.0 {
            write!(f, "{b:02x}")?;
        }
        Ok(())
    }
}

impl fmt::Debug for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SessionId({self})")
    }
}

impl Serialize for SessionId {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for SessionId {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = <std::borrow::Cow<'de, str>>::deserialize(d)?;
        Self::parse(&s).ok_or_else(|| serde::de::Error::custom("invalid session id"))
    }
}

/// The first message on a connection (client to host).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    /// The access token (see the host's token file).
    pub token: String,
    /// The oldest protocol version the client speaks.
    pub min: u16,
    /// The newest protocol version the client speaks.
    pub max: u16,
    /// Who connects, for the host's log (`termwire 0.12.0`).
    #[serde(default)]
    pub client: String,
}

/// The host accepted the connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    /// The protocol version both sides use from now on.
    pub version: u16,
    /// The build of the host (its app version), to tell an older host from the current one.
    pub build: String,
    /// The host's process id.
    pub pid: u32,
}

/// Why the host refused a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefusedReason {
    /// The token was wrong.
    Token,
    /// No protocol version both sides speak.
    Version,
    /// The host is busy (too many connections).
    Busy,
}

/// The host refused the connection and closes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Refused {
    pub reason: RefusedReason,
    /// The protocol versions the host speaks.
    pub min: u16,
    pub max: u16,
}

/// What a new session runs, and the app's data kept with it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSpec {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// The program's whole environment (the host's own is not passed on).
    #[serde(default)]
    pub env: Vec<(String, String)>,
    /// The directory to start in.
    #[serde(default)]
    pub cwd: Option<String>,
    pub cols: u16,
    pub rows: u16,
    /// The shell integration nonce of the session (command lines are trusted only with it).
    #[serde(default)]
    pub nonce: String,
    /// The program resume token the session's programs got (`OSC7577_TOKEN`), if resuming is
    /// on: the host keeps the session's resume records with it. Never sent back.
    #[serde(default)]
    pub resume_token: Option<String>,
    /// Data of the app kept with the session and returned by [`Op::List`] (the host does not
    /// read it): the tab's label, profile, owner, …
    #[serde(default)]
    pub meta: String,
}

impl fmt::Debug for CreateSpec {
    // Leaves out the environment and the token, which may hold secrets.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreateSpec")
            .field("program", &self.program)
            .field("args", &self.args.len())
            .field("env", &self.env.len())
            .field("cols", &self.cols)
            .field("rows", &self.rows)
            .finish_non_exhaustive()
    }
}

/// Whether `cols` × `rows` is a usable terminal size.
pub fn valid_size(cols: u16, rows: u16) -> bool {
    (1..=MAX_SIZE).contains(&cols) && (1..=MAX_SIZE).contains(&rows)
}

impl CreateSpec {
    /// Checks the limits and that nothing holds a NUL byte (which cannot reach a program).
    pub fn check(&self) -> Result<(), String> {
        let bad = |s: &str| s.contains('\0') || s.len() > MAX_STRING;
        if self.program.trim().is_empty() || bad(&self.program) {
            return Err("the program to run is missing or invalid".into());
        }
        if self.args.len() > MAX_ARGS || self.args.iter().any(|a| bad(a)) {
            return Err("an argument is invalid".into());
        }
        let total: usize = self.env.iter().map(|(k, v)| k.len() + v.len()).sum();
        if self.env.len() > MAX_ENV
            || total > MAX_ENV_TOTAL
            || self
                .env
                .iter()
                .any(|(k, v)| k.is_empty() || k.contains('=') || bad(k) || bad(v))
        {
            return Err("an environment variable is invalid".into());
        }
        if self.cwd.as_deref().is_some_and(bad) {
            return Err("the directory is invalid".into());
        }
        if !valid_size(self.cols, self.rows) {
            return Err("invalid terminal size".into());
        }
        if self.nonce.len() > MAX_NONCE || !self.nonce.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err("invalid nonce".into());
        }
        if self
            .resume_token
            .as_deref()
            .is_some_and(|t| !term_intel::resume::is_valid_token(t))
        {
            return Err("invalid resume token".into());
        }
        if self.meta.len() > MAX_META {
            return Err("the session's data is too large".into());
        }
        Ok(())
    }
}

/// What a client asks the host to do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Op {
    /// Starts a session, attached to this connection.
    Create {
        spec: CreateSpec,
    },
    /// Attaches this connection to a session (taking it from another connection): the reply,
    /// then the session's screen as output, then what it prints from then on.
    Attach {
        id: SessionId,
        cols: u16,
        rows: u16,
    },
    /// Leaves the session running without this connection.
    Detach {
        id: SessionId,
    },
    /// Ends the session (its program is killed).
    Close {
        id: SessionId,
    },
    Resize {
        id: SessionId,
        cols: u16,
        rows: u16,
    },
    /// The sessions the host runs.
    List,
    /// Ends the session and every process its program started (protocol version 2): how a
    /// background block is force quit.
    Kill {
        id: SessionId,
    },
    /// Holds the session's output back on this connection, or sends it on again (protocol
    /// version 3): what a client does while the terminal it shows the session in is behind,
    /// so that one session's output never waits in the connection ahead of the others' and
    /// of the replies. Output stays queued in the host meanwhile, and the program waits once
    /// that queue is full, as with a slow terminal. Only for the attachment made by request
    /// `attach` (the create or attach), so a late hold cannot hold a later attachment back.
    Hold {
        id: SessionId,
        attach: u32,
        hold: bool,
    },
}

/// A request: an operation and its number (echoed in the reply).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub req: u32,
    #[serde(flatten)]
    pub op: Op,
}

/// A program a terminal can be resumed with (see `term_intel::resume`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeProgram {
    pub argv: Vec<String>,
    pub cwd: Option<String>,
    /// It is the session's first process.
    pub first: bool,
}

/// A session as the host knows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: SessionId,
    /// The first process (the shell).
    pub pid: Option<u32>,
    /// Unix milliseconds.
    pub started_at: u64,
    pub cols: u16,
    pub rows: u16,
    /// The title the program set last (`OSC 0` / `2`).
    #[serde(default)]
    pub title: Option<String>,
    /// The working directory the shell reported last (shell integration).
    #[serde(default)]
    pub cwd: Option<String>,
    /// The command line running now (shell integration).
    #[serde(default)]
    pub running: Option<String>,
    /// A connection is attached.
    pub attached: bool,
    /// A full-screen program shows (the alternate screen).
    #[serde(default)]
    pub full_screen: bool,
    pub nonce: String,
    /// See [`CreateSpec::meta`].
    #[serde(default)]
    pub meta: String,
    /// In the reply to [`Op::Attach`] with a size: how many bytes of the output that follows
    /// draw the screen again (the rest is new output). 0 elsewhere.
    #[serde(default)]
    pub screen: u64,
}

/// Why a request failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    /// No such session (it ended, or another host runs it).
    NotFound,
    Invalid,
    /// The session could not be started.
    Failed,
    /// The host runs [`MAX_SESSIONS`] already.
    Full,
    /// The host is shutting down.
    Stopping,
}

/// The answer to a request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ReplyBody {
    Created { info: SessionInfo },
    Attached { info: SessionInfo },
    List { sessions: Vec<SessionInfo> },
    Done,
    Error { kind: ErrorKind, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub req: u32,
    #[serde(flatten)]
    pub body: ReplyBody,
}

/// Something that happened in an attached session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EventBody {
    /// The program to resume the terminal with changed (sent on attach too).
    Resume { program: Option<ResumeProgram> },
    /// The session ended (after the last of its output); `code` is its exit status.
    Exited { code: Option<u32> },
    /// Another connection attached to the session (or this one could not keep up): nothing
    /// more of it comes here.
    Detached,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: SessionId,
    #[serde(flatten)]
    pub body: EventBody,
}

/// One message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Message {
    Hello(Hello),
    Welcome(Welcome),
    Refused(Refused),
    Request(Request),
    Reply(Reply),
    Event(Event),
    Input { id: SessionId, data: Vec<u8> },
    Output { id: SessionId, data: Vec<u8> },
}

/// A frame that cannot be read.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum FrameError {
    #[error("frame of {0} bytes is too large")]
    TooLarge(usize),
    #[error("empty frame")]
    Empty,
    #[error("unknown message kind {0:#04x}")]
    UnknownKind(u8),
    #[error("malformed {0:?} message")]
    Malformed(Kind),
}

impl Message {
    fn kind(&self) -> Kind {
        match self {
            Self::Hello(_) => Kind::Hello,
            Self::Welcome(_) => Kind::Welcome,
            Self::Refused(_) => Kind::Refused,
            Self::Request(_) => Kind::Request,
            Self::Reply(_) => Kind::Reply,
            Self::Event(_) => Kind::Event,
            Self::Input { .. } => Kind::Input,
            Self::Output { .. } => Kind::Output,
        }
    }

    /// The whole frame, length prefix included. Data over [`MAX_DATA`] must be split by the
    /// caller; JSON is never larger than [`MAX_CONTROL`] for the bounded types here.
    pub fn encode(&self) -> Vec<u8> {
        let mut body = vec![self.kind() as u8];
        let json = |body: &mut Vec<u8>, v: &dyn erased::Json| v.write(body);
        match self {
            Self::Hello(m) => json(&mut body, m),
            Self::Welcome(m) => json(&mut body, m),
            Self::Refused(m) => json(&mut body, m),
            Self::Request(m) => json(&mut body, m),
            Self::Reply(m) => json(&mut body, m),
            Self::Event(m) => json(&mut body, m),
            Self::Input { id, data } | Self::Output { id, data } => {
                body.extend_from_slice(&id.0);
                body.extend_from_slice(data);
            }
        }
        let mut out = Vec::with_capacity(4 + body.len());
        out.extend_from_slice(&u32::try_from(body.len()).unwrap_or(u32::MAX).to_be_bytes());
        out.extend_from_slice(&body);
        out
    }

    /// Reads a frame's body (without the length prefix).
    pub fn decode(body: &[u8]) -> Result<Self, FrameError> {
        let (&first, payload) = body.split_first().ok_or(FrameError::Empty)?;
        if body.len() > MAX_FRAME {
            return Err(FrameError::TooLarge(body.len()));
        }
        let kind = Kind::from_byte(first).ok_or(FrameError::UnknownKind(first))?;
        let bad = || FrameError::Malformed(kind);
        let data = |p: &[u8]| -> Result<(SessionId, Vec<u8>), FrameError> {
            if p.len() < 16 || p.len() - 16 > MAX_DATA {
                return Err(bad());
            }
            let mut id = [0u8; 16];
            id.copy_from_slice(&p[..16]);
            Ok((SessionId(id), p[16..].to_vec()))
        };
        Ok(match kind {
            Kind::Hello => Self::Hello(json(payload, bad)?),
            Kind::Welcome => Self::Welcome(json(payload, bad)?),
            Kind::Refused => Self::Refused(json(payload, bad)?),
            Kind::Request => Self::Request(json(payload, bad)?),
            Kind::Reply => Self::Reply(json(payload, bad)?),
            Kind::Event => Self::Event(json(payload, bad)?),
            Kind::Input => {
                let (id, data) = data(payload)?;
                Self::Input { id, data }
            }
            Kind::Output => {
                let (id, data) = data(payload)?;
                Self::Output { id, data }
            }
        })
    }
}

/// A JSON payload of at most [`MAX_CONTROL`] bytes.
fn json<T: serde::de::DeserializeOwned>(
    p: &[u8],
    bad: impl Fn() -> FrameError,
) -> Result<T, FrameError> {
    if p.len() > MAX_CONTROL {
        return Err(bad());
    }
    serde_json::from_slice(p).map_err(|_| bad())
}

/// Serialising behind a trait object, so `encode` has one arm per kind without generics.
mod erased {
    pub trait Json {
        fn write(&self, out: &mut Vec<u8>);
    }
    impl<T: serde::Serialize> Json for T {
        fn write(&self, out: &mut Vec<u8>) {
            // Serialising these plain types cannot fail.
            let _ = serde_json::to_writer(out, self);
        }
    }
}

/// The length a frame's 4-byte prefix announces, if it is allowed.
pub fn frame_len(prefix: [u8; 4]) -> Result<usize, FrameError> {
    let len = u32::from_be_bytes(prefix) as usize;
    if len == 0 {
        return Err(FrameError::Empty);
    }
    if len > MAX_FRAME {
        return Err(FrameError::TooLarge(len));
    }
    Ok(len)
}

/// Splits a byte stream into messages (sans-IO), for tests and the fuzzer; the async reader
/// is [`read_message`].
#[derive(Debug, Default)]
pub struct Decoder {
    buf: Vec<u8>,
}

impl Decoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds received bytes.
    pub fn push(&mut self, data: &[u8]) {
        self.buf.extend_from_slice(data);
    }

    /// The next complete message, `Ok(None)` if more bytes are needed. After an error the
    /// stream cannot be read further.
    pub fn next_message(&mut self) -> Result<Option<Message>, FrameError> {
        let Some(prefix) = self.buf.first_chunk::<4>() else {
            return Ok(None);
        };
        let len = frame_len(*prefix)?;
        if self.buf.len() < 4 + len {
            return Ok(None);
        }
        let msg = Message::decode(&self.buf[4..4 + len]);
        self.buf.drain(..4 + len);
        msg.map(Some)
    }
}

/// Reads one message; `Ok(None)` at a clean end of the stream (between frames).
pub async fn read_message<R: tokio::io::AsyncRead + Unpin>(
    r: &mut R,
) -> std::io::Result<Option<Message>> {
    use tokio::io::AsyncReadExt as _;
    let mut prefix = [0u8; 4];
    match r.read_exact(&mut prefix).await {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = frame_len(prefix).map_err(invalid)?;
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).await?;
    Message::decode(&body).map(Some).map_err(invalid)
}

/// Writes one message.
pub async fn write_message<W: tokio::io::AsyncWrite + Unpin>(
    w: &mut W,
    msg: &Message,
) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt as _;
    w.write_all(&msg.encode()).await
}

fn invalid(e: FrameError) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, e)
}

/// The protocol version a client speaking `min..=max` and this build agree on.
pub fn negotiate(min: u16, max: u16) -> Option<u16> {
    let v = max.min(PROTOCOL_VERSION);
    (v >= min.max(MIN_PROTOCOL_VERSION) && min <= max).then_some(v)
}

/// Compares two tokens in time that depends only on their lengths.
pub fn token_eq(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> SessionId {
        SessionId([n; 16])
    }

    fn spec() -> CreateSpec {
        CreateSpec {
            program: "/bin/sh".into(),
            args: vec!["-l".into()],
            env: vec![("PATH".into(), "/usr/bin".into())],
            cwd: Some("/tmp".into()),
            cols: 80,
            rows: 24,
            nonce: "abc123".into(),
            resume_token: None,
            meta: "{}".into(),
        }
    }

    fn round_trip(m: &Message) {
        let bytes = m.encode();
        let mut d = Decoder::new();
        // Byte by byte: frames may arrive in any pieces.
        for b in &bytes {
            assert_eq!(d.next_message(), Ok(None));
            d.push(std::slice::from_ref(b));
        }
        assert_eq!(d.next_message().as_ref(), Ok(&Some(m.clone())));
        assert_eq!(d.next_message(), Ok(None));
    }

    #[test]
    fn every_message_round_trips() {
        let info = SessionInfo {
            id: id(7),
            pid: Some(42),
            started_at: 1_700_000_000_000,
            cols: 80,
            rows: 24,
            title: Some("vim".into()),
            cwd: Some("/home/me".into()),
            running: None,
            attached: true,
            full_screen: false,
            nonce: "n".into(),
            meta: "{\"label\":\"zsh\"}".into(),
            screen: 120,
        };
        for m in [
            Message::Hello(Hello {
                token: "t".into(),
                min: 1,
                max: 3,
                client: "termwire".into(),
            }),
            Message::Welcome(Welcome {
                version: 1,
                build: "0.11.0".into(),
                pid: 9,
            }),
            Message::Refused(Refused {
                reason: RefusedReason::Version,
                min: 1,
                max: 1,
            }),
            Message::Request(Request {
                req: 3,
                op: Op::Create { spec: spec() },
            }),
            Message::Request(Request {
                req: 4,
                op: Op::Attach {
                    id: id(1),
                    cols: 100,
                    rows: 30,
                },
            }),
            Message::Request(Request {
                req: 5,
                op: Op::List,
            }),
            Message::Request(Request {
                req: 6,
                op: Op::Hold {
                    id: id(1),
                    attach: 4,
                    hold: true,
                },
            }),
            Message::Reply(Reply {
                req: 5,
                body: ReplyBody::List {
                    sessions: vec![info.clone()],
                },
            }),
            Message::Reply(Reply {
                req: 6,
                body: ReplyBody::Error {
                    kind: ErrorKind::NotFound,
                    message: "gone".into(),
                },
            }),
            Message::Event(Event {
                id: id(2),
                body: EventBody::Resume {
                    program: Some(ResumeProgram {
                        argv: vec!["vim".into()],
                        cwd: None,
                        first: false,
                    }),
                },
            }),
            Message::Event(Event {
                id: id(2),
                body: EventBody::Exited { code: Some(1) },
            }),
            Message::Input {
                id: id(3),
                data: b"ls\r".to_vec(),
            },
            Message::Output {
                id: id(3),
                data: vec![0, 0x1b, 0xff],
            },
            Message::Output {
                id: id(3),
                data: Vec::new(),
            },
        ] {
            round_trip(&m);
        }
    }

    #[test]
    fn frames_over_the_limits_are_refused() {
        // The prefix alone is enough to refuse a huge frame (nothing is allocated for it).
        let mut d = Decoder::new();
        d.push(&u32::MAX.to_be_bytes());
        assert_eq!(
            d.next_message(),
            Err(FrameError::TooLarge(u32::MAX as usize))
        );
        assert_eq!(frame_len([0, 0, 0, 0]), Err(FrameError::Empty));
        // Data over MAX_DATA.
        let mut body = vec![Kind::Output as u8];
        body.extend_from_slice(&[0; 16]);
        body.extend(std::iter::repeat_n(b'x', MAX_DATA + 1));
        assert_eq!(
            Message::decode(&body),
            Err(FrameError::Malformed(Kind::Output))
        );
        // A data frame without its id.
        assert_eq!(
            Message::decode(&[Kind::Input as u8, 1, 2]),
            Err(FrameError::Malformed(Kind::Input))
        );
        assert_eq!(Message::decode(&[0x7f]), Err(FrameError::UnknownKind(0x7f)));
        assert_eq!(
            Message::decode(&[Kind::Hello as u8, b'{']),
            Err(FrameError::Malformed(Kind::Hello))
        );
    }

    #[test]
    fn unknown_fields_are_ignored() {
        // A newer peer may add fields: an older one reads what it knows.
        let mut body = vec![Kind::Welcome as u8];
        body.extend_from_slice(br#"{"version":1,"build":"9.9.9","pid":3,"later":[1,2]}"#);
        assert_eq!(
            Message::decode(&body),
            Ok(Message::Welcome(Welcome {
                version: 1,
                build: "9.9.9".into(),
                pid: 3
            }))
        );
    }

    #[test]
    fn versions_are_negotiated() {
        assert_eq!(negotiate(1, 1), Some(1));
        // An older client: Kill and Hold are not asked for then.
        assert_eq!(negotiate(1, 2), Some(2));
        assert_eq!(negotiate(1, 3), Some(3));
        // A newer client that still speaks this version.
        assert_eq!(negotiate(1, 7), Some(PROTOCOL_VERSION));
        // One that no longer does, or nonsense ranges.
        assert_eq!(negotiate(PROTOCOL_VERSION + 1, PROTOCOL_VERSION + 3), None);
        assert_eq!(negotiate(0, 0), None);
        assert_eq!(negotiate(3, 1), None);
    }

    #[test]
    fn session_ids_are_hex() {
        let i = SessionId::random().expect("randomness");
        let s = i.to_string();
        assert_eq!(s.len(), 32);
        assert_eq!(SessionId::parse(&s), Some(i));
        assert_eq!(SessionId::parse(&s.to_uppercase()), Some(i));
        assert_eq!(SessionId::parse("zz"), None);
        assert_eq!(SessionId::parse(&"g".repeat(32)), None);
        assert_ne!(SessionId::random(), SessionId::random());
    }

    type Change = Box<dyn Fn(&mut CreateSpec)>;

    #[test]
    fn specs_are_checked() {
        assert_eq!(spec().check(), Ok(()));
        let cases: Vec<Change> = vec![
            Box::new(|s| s.program = " ".into()),
            Box::new(|s| s.program = "a\0b".into()),
            Box::new(|s| s.args = vec!["x".into(); MAX_ARGS + 1]),
            Box::new(|s| s.env = vec![("A=B".into(), "c".into())]),
            Box::new(|s| s.env = vec![(String::new(), "c".into())]),
            Box::new(|s| s.cwd = Some("/\0".into())),
            Box::new(|s| s.cols = 0),
            Box::new(|s| s.rows = MAX_SIZE + 1),
            Box::new(|s| s.nonce = "not hex!".into()),
            Box::new(|s| s.resume_token = Some("short".into())),
            Box::new(|s| s.meta = "x".repeat(MAX_META + 1)),
        ];
        for (i, change) in cases.iter().enumerate() {
            let mut s = spec();
            change(&mut s);
            assert!(s.check().is_err(), "case {i}");
        }
        // The environment and token are never in debug output.
        let mut s = spec();
        s.env = vec![("SECRET".into(), "hunter2".into())];
        assert!(!format!("{s:?}").contains("hunter2"));
    }

    #[test]
    fn tokens_compare_in_constant_time() {
        assert!(token_eq("abc", "abc"));
        assert!(!token_eq("abc", "abd"));
        assert!(!token_eq("abc", "ab"));
    }
}
