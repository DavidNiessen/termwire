// SPDX-License-Identifier: GPL-3.0-or-later
//! X11 forwarding with cookie spoofing, the way OpenSSH does it.
//!
//! The server is handed a random *fake* `MIT-MAGIC-COOKIE-1`. Every X11 channel the server
//! opens must start with an X11 connection setup that carries exactly that fake cookie; it is
//! then replaced by the real cookie of the local display (read from the Xauthority file) before
//! anything reaches the local X server. A channel with any other cookie is closed without
//! touching the display, so the real cookie never leaves this machine.
//!
//! Forwarded programs get full access to the local display (like `ssh -Y`): they can read
//! keystrokes and the screen of other X clients. Only enable it for hosts you trust.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use zeroize::Zeroizing;

/// The only X authorization protocol that is forwarded.
pub const MIT_MAGIC_COOKIE: &str = "MIT-MAGIC-COOKIE-1";

/// Length of an `MIT-MAGIC-COOKIE-1` cookie in bytes.
const COOKIE_LEN: usize = 16;

/// First TCP port of X displays (`:0` listens on 6000).
const X_TCP_PORT_BASE: u32 = 6000;

/// `family` values of Xauthority entries.
const FAMILY_INTERNET: u16 = 0;
const FAMILY_INTERNET6: u16 = 6;
const FAMILY_LOCAL: u16 = 256;
const FAMILY_WILD: u16 = 65535;

/// Why X11 forwarding cannot be set up.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum X11Error {
    /// `DISPLAY` is not set and no display was given.
    #[error("no X display is set (DISPLAY is empty)")]
    NoDisplay,
    /// The display name could not be parsed.
    #[error("invalid X display name {0:?}")]
    InvalidDisplay(String),
    /// The system has no secure random source.
    #[error("could not generate an X11 cookie: {0}")]
    Random(String),
}

/// Where the local X server listens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum X11Endpoint {
    /// A Unix domain socket, e.g. `/tmp/.X11-unix/X0` or XQuartz's launchd socket.
    #[cfg(unix)]
    Unix(PathBuf),
    /// A TCP port, e.g. `localhost:6000` for VcXsrv or X410 on Windows.
    Tcp { host: String, port: u16 },
}

/// A parsed X display name such as `:0`, `localhost:10.0` or
/// `/private/tmp/com.apple.launchd.x/org.xquartz:0`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct X11Display {
    /// How to reach the X server.
    pub endpoint: X11Endpoint,
    /// Display number (`:N`).
    pub number: u32,
    /// Screen number (`:N.S`), sent to the server in the forwarding request.
    pub screen: u32,
}

impl X11Display {
    /// Parses a display name in the forms Xlib and xcb accept.
    pub fn parse(name: &str) -> Result<Self, X11Error> {
        let invalid = || X11Error::InvalidDisplay(name.to_owned());
        let name = name.trim();
        if name.is_empty() {
            return Err(X11Error::NoDisplay);
        }
        let colon = name.rfind(':').ok_or_else(invalid)?;
        let (host, rest) = (&name[..colon], &name[colon + 1..]);
        let (number, screen) = match rest.split_once('.') {
            Some((n, s)) => (n, Some(s)),
            None => (rest, None),
        };
        let number: u32 = parse_decimal(number).ok_or_else(invalid)?;
        let screen: u32 = match screen {
            Some(s) => parse_decimal(s).ok_or_else(invalid)?,
            None => 0,
        };
        let endpoint = if host.starts_with('/') {
            // A socket path (XQuartz): the socket file itself is named `<name>:<number>`.
            #[cfg(unix)]
            {
                X11Endpoint::Unix(PathBuf::from(format!("{host}:{number}")))
            }
            #[cfg(not(unix))]
            {
                return Err(invalid());
            }
        } else {
            let host = host.strip_prefix("tcp/").unwrap_or(host);
            let host = host
                .strip_prefix('[')
                .and_then(|h| h.strip_suffix(']'))
                .unwrap_or(host);
            let port = u16::try_from(X_TCP_PORT_BASE + number).map_err(|_| invalid())?;
            if host.is_empty() || host == "unix" {
                local_endpoint(number, port)
            } else {
                if host.chars().any(|c| c.is_whitespace() || c == '/') {
                    return Err(invalid());
                }
                X11Endpoint::Tcp {
                    host: host.to_owned(),
                    port,
                }
            }
        };
        Ok(Self {
            endpoint,
            number,
            screen,
        })
    }

    /// Whether the display is on this machine (decides which Xauthority entries apply).
    fn is_local(&self) -> bool {
        match &self.endpoint {
            #[cfg(unix)]
            X11Endpoint::Unix(_) => true,
            X11Endpoint::Tcp { host, .. } => {
                host.eq_ignore_ascii_case("localhost")
                    || host
                        .parse::<std::net::IpAddr>()
                        .is_ok_and(|ip| ip.is_loopback())
            }
        }
    }

    async fn connect(&self) -> io::Result<Box<dyn Stream>> {
        match &self.endpoint {
            #[cfg(unix)]
            X11Endpoint::Unix(path) => Ok(Box::new(tokio::net::UnixStream::connect(path).await?)),
            X11Endpoint::Tcp { host, port } => {
                let s = tokio::net::TcpStream::connect((host.as_str(), *port)).await?;
                let _ = s.set_nodelay(true);
                Ok(Box::new(s))
            }
        }
    }
}

#[cfg(unix)]
fn local_endpoint(number: u32, _port: u16) -> X11Endpoint {
    X11Endpoint::Unix(PathBuf::from(format!("/tmp/.X11-unix/X{number}")))
}

#[cfg(not(unix))]
fn local_endpoint(_number: u32, port: u16) -> X11Endpoint {
    X11Endpoint::Tcp {
        host: "localhost".to_owned(),
        port,
    }
}

fn parse_decimal(s: &str) -> Option<u32> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

/// One entry of an Xauthority file.
#[derive(Clone, PartialEq, Eq)]
pub struct XauthEntry {
    pub family: u16,
    pub address: Vec<u8>,
    /// Display number as written in the file (decimal text).
    pub number: String,
    pub name: String,
    pub data: Zeroizing<Vec<u8>>,
}

impl std::fmt::Debug for XauthEntry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("XauthEntry")
            .field("family", &self.family)
            .field("address", &String::from_utf8_lossy(&self.address))
            .field("number", &self.number)
            .field("name", &self.name)
            .field("data", &"<redacted>")
            .finish()
    }
}

/// Parses an Xauthority file. A truncated last entry is ignored.
#[must_use]
pub fn parse_xauthority(mut bytes: &[u8]) -> Vec<XauthEntry> {
    fn u16_be(b: &mut &[u8]) -> Option<u16> {
        let (head, rest) = b.split_first_chunk::<2>()?;
        *b = rest;
        Some(u16::from_be_bytes(*head))
    }
    fn counted(b: &mut &[u8]) -> Option<Vec<u8>> {
        let len = usize::from(u16_be(b)?);
        if b.len() < len {
            return None;
        }
        let (head, rest) = b.split_at(len);
        *b = rest;
        Some(head.to_vec())
    }
    let mut out = Vec::new();
    loop {
        let entry = (|| {
            let family = u16_be(&mut bytes)?;
            let address = counted(&mut bytes)?;
            let number = String::from_utf8(counted(&mut bytes)?).ok()?;
            let name = String::from_utf8(counted(&mut bytes)?).ok()?;
            let data = Zeroizing::new(counted(&mut bytes)?);
            Some(XauthEntry {
                family,
                address,
                number,
                name,
                data,
            })
        })();
        match entry {
            Some(e) => out.push(e),
            None => return out,
        }
    }
}

/// Picks the `MIT-MAGIC-COOKIE-1` for `display` from Xauthority entries, preferring an entry
/// for this machine's host name over any other local or wildcard entry.
#[must_use]
pub fn find_cookie(
    entries: &[XauthEntry],
    display: &X11Display,
    hostname: Option<&str>,
) -> Option<Zeroizing<Vec<u8>>> {
    let number = display.number.to_string();
    let candidates = entries
        .iter()
        .filter(|e| e.name == MIT_MAGIC_COOKIE && e.number == number && e.data.len() == COOKIE_LEN);
    let rank = |e: &XauthEntry| -> Option<u8> {
        if display.is_local() {
            match e.family {
                FAMILY_LOCAL if hostname.is_some_and(|h| e.address == h.as_bytes()) => Some(0),
                FAMILY_LOCAL => Some(1),
                FAMILY_WILD => Some(2),
                _ => None,
            }
        } else {
            let ip = match &display.endpoint {
                X11Endpoint::Tcp { host, .. } => host.parse::<std::net::IpAddr>().ok(),
                #[cfg(unix)]
                X11Endpoint::Unix(_) => return None,
            };
            match (e.family, ip) {
                (FAMILY_INTERNET, Some(std::net::IpAddr::V4(v4))) if e.address == v4.octets() => {
                    Some(0)
                }
                (FAMILY_INTERNET6, Some(std::net::IpAddr::V6(v6))) if e.address == v6.octets() => {
                    Some(0)
                }
                (FAMILY_WILD, _) => Some(2),
                _ => None,
            }
        }
    };
    candidates
        .filter_map(|e| rank(e).map(|r| (r, e)))
        .min_by_key(|(r, _)| *r)
        .map(|(_, e)| e.data.clone())
}

/// A display to forward to, with its real cookie and the fake one given to the server.
#[derive(Clone)]
pub struct X11Forward {
    display: X11Display,
    real_cookie: Option<Zeroizing<Vec<u8>>>,
    fake_cookie: Zeroizing<[u8; COOKIE_LEN]>,
}

impl std::fmt::Debug for X11Forward {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("X11Forward")
            .field("display", &self.display)
            .field("has_real_cookie", &self.real_cookie.is_some())
            .finish_non_exhaustive()
    }
}

impl X11Forward {
    /// Forwards to `display` (a `DISPLAY` value), reading its cookie from `xauthority` (or
    /// `$XAUTHORITY`, or `~/.Xauthority`). Without a cookie the server must accept connections
    /// without authorization, as VcXsrv and X410 do by default.
    pub fn new(display: &str, xauthority: Option<&Path>) -> Result<Self, X11Error> {
        let display = X11Display::parse(display)?;
        let path = xauthority
            .map(Path::to_path_buf)
            .or_else(default_xauthority);
        let real_cookie = path
            .and_then(|p| std::fs::read(p).ok())
            .map(Zeroizing::new)
            .and_then(|bytes| {
                find_cookie(&parse_xauthority(&bytes), &display, hostname().as_deref())
            });
        Self::with_cookie(display, real_cookie)
    }

    /// Forwards to `display` with an explicit real cookie (`None`: no authorization).
    pub fn with_cookie(
        display: X11Display,
        real_cookie: Option<Zeroizing<Vec<u8>>>,
    ) -> Result<Self, X11Error> {
        let mut fake_cookie = Zeroizing::new([0u8; COOKIE_LEN]);
        getrandom::fill(fake_cookie.as_mut()).map_err(|e| X11Error::Random(e.to_string()))?;
        Ok(Self {
            display,
            real_cookie,
            fake_cookie,
        })
    }

    /// Forwards to `$DISPLAY`.
    pub fn from_env() -> Result<Self, X11Error> {
        let display = std::env::var("DISPLAY").unwrap_or_default();
        Self::new(&display, None)
    }

    /// The display this forwards to.
    #[must_use]
    pub fn display(&self) -> &X11Display {
        &self.display
    }

    /// Whether a real cookie was found for the display.
    #[must_use]
    pub fn has_cookie(&self) -> bool {
        self.real_cookie.is_some()
    }

    /// The fake cookie in the hex form `x11-req` carries.
    pub(crate) fn fake_cookie_hex(&self) -> Zeroizing<String> {
        Zeroizing::new(hex::encode(self.fake_cookie.as_ref()))
    }

    fn matches(&self, cookie: &[u8]) -> bool {
        cookie.len() == COOKIE_LEN && bool::from(cookie.ct_eq(self.fake_cookie.as_ref()))
    }
}

fn default_xauthority() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("XAUTHORITY").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(p));
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(PathBuf::from(home).join(".Xauthority"))
}

/// This machine's host name, as `xauth` writes it into `FamilyLocal` entries.
fn hostname() -> Option<String> {
    let from_file = |p: &str| {
        std::fs::read_to_string(p)
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
    };
    from_file("/proc/sys/kernel/hostname")
        .or_else(|| from_file("/etc/hostname"))
        .or_else(|| std::env::var("HOSTNAME").ok().filter(|s| !s.is_empty()))
        .or_else(|| std::env::var("COMPUTERNAME").ok().filter(|s| !s.is_empty()))
}

/// The connection setup an X client sends first.
struct Setup {
    big_endian: bool,
    /// Bytes 0..12 of the setup, with the lengths still those of the client.
    header: [u8; 12],
    auth_name: Vec<u8>,
    auth_data: Zeroizing<Vec<u8>>,
}

fn pad4(n: usize) -> usize {
    (4 - n % 4) % 4
}

async fn read_setup<R: AsyncRead + Unpin>(r: &mut R) -> io::Result<Setup> {
    let mut header = [0u8; 12];
    r.read_exact(&mut header).await?;
    let big_endian = match header[0] {
        b'B' => true,
        b'l' => false,
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "not an X11 connection setup",
            ));
        }
    };
    let u16_at = |i: usize| {
        let b = [header[i], header[i + 1]];
        usize::from(if big_endian {
            u16::from_be_bytes(b)
        } else {
            u16::from_le_bytes(b)
        })
    };
    let (n, d) = (u16_at(6), u16_at(8));
    let mut auth_name = vec![0u8; n + pad4(n)];
    r.read_exact(&mut auth_name).await?;
    auth_name.truncate(n);
    let mut auth_data = Zeroizing::new(vec![0u8; d + pad4(d)]);
    r.read_exact(&mut auth_data).await?;
    auth_data.truncate(d);
    Ok(Setup {
        big_endian,
        header,
        auth_name,
        auth_data,
    })
}

/// Encodes the setup again with `cookie` as its authorization (none if `None`).
fn encode_setup(setup: &Setup, cookie: Option<&[u8]>) -> Zeroizing<Vec<u8>> {
    let (name, data): (&[u8], &[u8]) = match cookie {
        Some(c) => (MIT_MAGIC_COOKIE.as_bytes(), c),
        None => (b"", b""),
    };
    let enc = |v: usize| {
        let v = u16::try_from(v).unwrap_or(u16::MAX);
        if setup.big_endian {
            v.to_be_bytes()
        } else {
            v.to_le_bytes()
        }
    };
    let mut out = Zeroizing::new(Vec::with_capacity(12 + 2 * 64));
    out.extend_from_slice(&setup.header[..6]);
    out.extend_from_slice(&enc(name.len()));
    out.extend_from_slice(&enc(data.len()));
    out.extend_from_slice(&setup.header[10..12]);
    out.extend_from_slice(name);
    out.extend(std::iter::repeat_n(0, pad4(name.len())));
    out.extend_from_slice(data);
    out.extend(std::iter::repeat_n(0, pad4(data.len())));
    out
}

/// Serves one X11 channel: checks the fake cookie, swaps in the real one and relays bytes
/// between the channel and the local display.
pub(crate) async fn serve<S>(mut channel: S, forwards: Vec<Arc<X11Forward>>) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let setup = read_setup(&mut channel).await?;
    let forward = forwards
        .iter()
        .find(|f| setup.auth_name == MIT_MAGIC_COOKIE.as_bytes() && f.matches(&setup.auth_data))
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "X11 connection with a wrong authorization cookie",
            )
        })?;
    let mut display = forward.display.connect().await?;
    let real = forward.real_cookie.as_deref().map(Vec::as_slice);
    display.write_all(&encode_setup(&setup, real)).await?;
    tokio::io::copy_bidirectional(&mut channel, &mut display).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn parses_local_displays() {
        let d = X11Display::parse(":0").expect("ok");
        assert_eq!(d.endpoint, X11Endpoint::Unix("/tmp/.X11-unix/X0".into()));
        assert_eq!((d.number, d.screen), (0, 0));
        let d = X11Display::parse("unix:10.2").expect("ok");
        assert_eq!(d.endpoint, X11Endpoint::Unix("/tmp/.X11-unix/X10".into()));
        assert_eq!((d.number, d.screen), (10, 2));
        let d = X11Display::parse("/private/tmp/com.apple.launchd.abc/org.xquartz:0").expect("ok");
        assert_eq!(
            d.endpoint,
            X11Endpoint::Unix("/private/tmp/com.apple.launchd.abc/org.xquartz:0".into())
        );
    }

    #[test]
    fn parses_tcp_displays() {
        let d = X11Display::parse("localhost:10.0").expect("ok");
        assert_eq!(
            d.endpoint,
            X11Endpoint::Tcp {
                host: "localhost".into(),
                port: 6010
            }
        );
        let d = X11Display::parse("tcp/10.0.0.2:1").expect("ok");
        assert_eq!(
            d.endpoint,
            X11Endpoint::Tcp {
                host: "10.0.0.2".into(),
                port: 6001
            }
        );
        let d = X11Display::parse("[::1]:0").expect("ok");
        assert_eq!(
            d.endpoint,
            X11Endpoint::Tcp {
                host: "::1".into(),
                port: 6000
            }
        );
        assert!(d.is_local());
    }

    #[test]
    fn rejects_bad_displays() {
        assert_eq!(X11Display::parse(""), Err(X11Error::NoDisplay));
        for bad in ["foo", ":", ":x", ":0.", ":-1", ":+1", "host:70000", "a b:0"] {
            assert!(
                matches!(X11Display::parse(bad), Err(X11Error::InvalidDisplay(_))),
                "{bad}"
            );
        }
    }

    fn entry(family: u16, address: &[u8], number: &str, data: &[u8]) -> Vec<u8> {
        let mut out = family.to_be_bytes().to_vec();
        for field in [
            address,
            number.as_bytes(),
            MIT_MAGIC_COOKIE.as_bytes(),
            data,
        ] {
            out.extend_from_slice(&u16::try_from(field.len()).expect("ok").to_be_bytes());
            out.extend_from_slice(field);
        }
        out
    }

    #[test]
    fn picks_the_cookie_for_this_host_and_display() {
        let mut file = entry(FAMILY_LOCAL, b"other", "0", &[1; 16]);
        file.extend(entry(FAMILY_LOCAL, b"me", "1", &[2; 16]));
        file.extend(entry(FAMILY_LOCAL, b"me", "0", &[3; 16]));
        file.extend(entry(FAMILY_WILD, b"", "0", &[4; 16]));
        file.extend(entry(FAMILY_INTERNET, &[10, 0, 0, 2], "0", &[5; 16]));
        file.extend_from_slice(&[0, 1, 0]); // truncated trailing entry
        let entries = parse_xauthority(&file);
        assert_eq!(entries.len(), 5);
        let local = X11Display::parse("localhost:0").expect("ok");
        assert_eq!(
            find_cookie(&entries, &local, Some("me")).as_deref(),
            Some(&vec![3; 16])
        );
        assert_eq!(
            find_cookie(&entries, &local, None).as_deref(),
            Some(&vec![1; 16])
        );
        let remote = X11Display::parse("10.0.0.2:0").expect("ok");
        assert_eq!(
            find_cookie(&entries, &remote, Some("me")).as_deref(),
            Some(&vec![5; 16])
        );
        let none = X11Display::parse("localhost:7").expect("ok");
        assert_eq!(find_cookie(&entries, &none, Some("me")), None);
    }

    fn client_setup(big_endian: bool, name: &[u8], data: &[u8]) -> Vec<u8> {
        let enc = |v: usize| {
            let v = u16::try_from(v).expect("ok");
            if big_endian {
                v.to_be_bytes()
            } else {
                v.to_le_bytes()
            }
        };
        let mut out = vec![if big_endian { b'B' } else { b'l' }, 0];
        out.extend_from_slice(&enc(11));
        out.extend_from_slice(&enc(0));
        out.extend_from_slice(&enc(name.len()));
        out.extend_from_slice(&enc(data.len()));
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(name);
        out.extend(std::iter::repeat_n(0, pad4(name.len())));
        out.extend_from_slice(data);
        out.extend(std::iter::repeat_n(0, pad4(data.len())));
        out
    }

    #[tokio::test]
    async fn rewrites_the_cookie_in_both_byte_orders() {
        for big_endian in [true, false] {
            let bytes = client_setup(big_endian, MIT_MAGIC_COOKIE.as_bytes(), &[7; 16]);
            let setup = read_setup(&mut bytes.as_slice()).await.expect("ok");
            assert_eq!(setup.auth_data.as_slice(), &[7; 16]);
            let out = encode_setup(&setup, Some(&[9; 16]));
            assert_eq!(
                out.as_slice(),
                client_setup(big_endian, MIT_MAGIC_COOKIE.as_bytes(), &[9; 16])
            );
            let out = encode_setup(&setup, None);
            assert_eq!(out.as_slice(), client_setup(big_endian, b"", b""));
        }
    }

    #[tokio::test]
    async fn rejects_garbage_setups() {
        let mut bytes: &[u8] = b"GET / HTTP/1.1\r\n\r\n";
        assert!(read_setup(&mut bytes).await.is_err());
        let short = client_setup(true, MIT_MAGIC_COOKIE.as_bytes(), &[7; 16]);
        assert!(read_setup(&mut &short[..20]).await.is_err());
    }

    #[cfg(unix)]
    fn fake_display() -> (tokio::net::UnixListener, X11Display, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "termwire-x11-{}-{}",
            std::process::id(),
            hex::encode({
                let mut b = [0u8; 8];
                getrandom::fill(&mut b).expect("ok");
                b
            })
        ));
        std::fs::create_dir_all(&dir).expect("ok");
        let display = X11Display::parse(&format!("{}/X:0", dir.display())).expect("ok");
        let X11Endpoint::Unix(path) = &display.endpoint else {
            unreachable!()
        };
        let listener = tokio::net::UnixListener::bind(path).expect("ok");
        (listener, display, dir)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn relays_with_the_real_cookie_and_refuses_the_wrong_one() {
        let (listener, display, dir) = fake_display();
        let forward = Arc::new(
            X11Forward::with_cookie(display, Some(Zeroizing::new(vec![9; 16]))).expect("ok"),
        );
        let fake = forward.fake_cookie.to_vec();

        // Right cookie: the X server sees the real one, and bytes flow both ways.
        let (mut client, channel) = tokio::io::duplex(4096);
        let task = tokio::spawn(serve(channel, vec![Arc::clone(&forward)]));
        client
            .write_all(&client_setup(true, MIT_MAGIC_COOKIE.as_bytes(), &fake))
            .await
            .expect("ok");
        let (mut server, _) = listener.accept().await.expect("ok");
        let expected = client_setup(true, MIT_MAGIC_COOKIE.as_bytes(), &[9; 16]);
        let mut got = vec![0u8; expected.len()];
        server.read_exact(&mut got).await.expect("ok");
        assert_eq!(got, expected);
        server.write_all(b"reply").await.expect("ok");
        let mut reply = [0u8; 5];
        client.read_exact(&mut reply).await.expect("ok");
        assert_eq!(&reply, b"reply");
        drop(client);
        drop(server);
        task.await.expect("ok").expect("ok");

        // Wrong cookie: refused before the display is contacted.
        let (mut client, channel) = tokio::io::duplex(4096);
        let task = tokio::spawn(serve(channel, vec![forward]));
        client
            .write_all(&client_setup(true, MIT_MAGIC_COOKIE.as_bytes(), &[1; 16]))
            .await
            .expect("ok");
        let err = task.await.expect("ok").expect_err("refused");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        let accepted =
            tokio::time::timeout(std::time::Duration::from_millis(100), listener.accept()).await;
        assert!(accepted.is_err(), "the display must not be contacted");
        let _ = std::fs::remove_dir_all(dir);
    }
}
