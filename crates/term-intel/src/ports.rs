// SPDX-License-Identifier: GPL-3.0-or-later
//! TCP ports a Linux machine listens on, from the socket tables the kernel keeps under
//! `/proc/net` (and, for this device on macOS and Windows, from `netstat`'s output).
//!
//! The tables are read over the session's SFTP channel like any other file, so nothing is run
//! on the server. They are untrusted input: every line is checked, the number of lines looked
//! at and the number of ports returned are bounded, and a line that does not parse is skipped.
//! Hosts without `/proc` (macOS, BSD, Windows) simply list none.
//!
//! A line of `/proc/net/tcp` looks like this (the header names the columns):
//!
//! ```text
//!   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
//!    0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41237 …
//! ```
//!
//! The address is the kernel's 32-bit words printed in hex in the machine's byte order (little
//! endian on every common server CPU), the port is in hex, and state `0A` is `LISTEN`.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// The IPv4 socket table.
pub const TCP: &str = "/proc/net/tcp";
/// The IPv6 socket table.
pub const TCP6: &str = "/proc/net/tcp6";

/// At most this many lines of a table are looked at. The kernel lists listening sockets
/// before connected ones, so they come first even on a busy server.
pub const MAX_LINES: usize = 16_384;
/// At most this many listening ports are returned.
pub const MAX_PORTS: usize = 256;

/// The `st` column of a socket in the `LISTEN` state.
const LISTEN: &str = "0A";

/// A TCP port a machine listens on, on the loopback interface or on every interface.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Listener {
    pub port: u16,
    /// `127.0.0.1` (any loopback address), `::1`, `0.0.0.0` or `::`.
    pub addr: IpAddr,
}

impl Listener {
    /// Listens on every interface (`0.0.0.0` or `::`), not only the loopback one.
    #[must_use]
    pub fn any(&self) -> bool {
        self.addr.is_unspecified()
    }

    /// The host name a forward through SSH connects to, on the machine itself, to reach it.
    #[must_use]
    pub fn connect_host(&self) -> String {
        if self.any() {
            // Every interface: the loopback one included.
            "localhost".to_owned()
        } else {
            self.addr.to_string()
        }
    }
}

/// The ports listened on in one socket table (`/proc/net/tcp`, or `/proc/net/tcp6` when
/// `v6`), on loopback or every interface only, in the order listed, without repeats.
#[must_use]
pub fn listeners(table: &str, v6: bool) -> Vec<Listener> {
    let mut out: Vec<Listener> = Vec::new();
    for line in table.lines().take(MAX_LINES) {
        let Some(l) = parse_line(line, v6) else {
            continue;
        };
        if !out.contains(&l) {
            out.push(l);
            if out.len() >= MAX_PORTS {
                break;
            }
        }
    }
    out
}

/// The listeners of both tables, one per port, by port: a port listened on everywhere wins
/// over the same port on loopback only (`localhost` reaches both), and IPv4 over IPv6.
#[must_use]
pub fn merge(v4: &[Listener], v6: &[Listener]) -> Vec<Listener> {
    let mut all: Vec<Listener> = v4.iter().chain(v6).copied().collect();
    // Stable: for the same port and the same reach, IPv4 (listed first) stays first.
    all.sort_by_key(|l| (l.port, !l.any()));
    all.dedup_by_key(|l| l.port);
    all.truncate(MAX_PORTS);
    all
}

/// The ports listened on, from the output of BSD's and macOS' `netstat -an -p tcp`, on
/// loopback or every interface only, in the order listed, without repeats:
///
/// ```text
/// Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
/// tcp4       0      0  127.0.0.1.5173         *.*                    LISTEN
/// tcp46      0      0  *.3000                 *.*                    LISTEN
/// tcp6       0      0  ::1.5173               *.*                    LISTEN
/// ```
#[must_use]
pub fn netstat_bsd(output: &str) -> Vec<Listener> {
    collect(output.lines().filter_map(|line| {
        let cols: Vec<&str> = line.split_ascii_whitespace().collect();
        let [proto, _, _, local, foreign, state, ..] = cols.as_slice() else {
            return None;
        };
        if !proto.starts_with("tcp") || *foreign != "*.*" || *state != "LISTEN" {
            return None;
        }
        // The port follows the address' last dot.
        let (addr, port) = local.rsplit_once('.')?;
        let port = decimal_port(port)?;
        let addr = if addr == "*" {
            if proto.ends_with('6') && !proto.ends_with("46") {
                IpAddr::V6(Ipv6Addr::UNSPECIFIED)
            } else {
                IpAddr::V4(Ipv4Addr::UNSPECIFIED)
            }
        } else {
            // `fe80::1%lo0`: a scoped address, never loopback or unspecified.
            addr.parse().ok()?
        };
        reachable(addr, port)
    }))
}

/// The ports listened on, from the output of Windows' `netstat -an -p TCP` (or `-p TCPv6`),
/// on loopback or every interface only, in the order listed, without repeats. The state
/// column is in the system's language: a listening socket is told by its foreign address,
/// whose port is 0.
///
/// ```text
///   Proto  Local Address          Foreign Address        State
///   TCP    0.0.0.0:135            0.0.0.0:0              LISTENING
///   TCP    [::1]:5173             [::]:0                 LISTENING
/// ```
#[must_use]
pub fn netstat_windows(output: &str) -> Vec<Listener> {
    collect(output.lines().filter_map(|line| {
        let mut cols = line.split_ascii_whitespace();
        if !cols.next()?.eq_ignore_ascii_case("tcp") {
            return None;
        }
        let local = cols.next()?;
        let foreign = cols.next()?;
        if !foreign.ends_with(":0") {
            return None;
        }
        let (addr, port) = local.rsplit_once(':')?;
        let port = decimal_port(port)?;
        let addr = addr.trim_start_matches('[').trim_end_matches(']');
        reachable(addr.parse().ok()?, port)
    }))
}

/// Up to [`MAX_PORTS`] listeners without repeats, from at most [`MAX_LINES`] lines.
fn collect(found: impl Iterator<Item = Listener>) -> Vec<Listener> {
    let mut out: Vec<Listener> = Vec::new();
    for l in found.take(MAX_LINES) {
        if !out.contains(&l) {
            out.push(l);
            if out.len() >= MAX_PORTS {
                break;
            }
        }
    }
    out
}

/// A port of 1 to 5 decimal digits, not 0.
fn decimal_port(s: &str) -> Option<u16> {
    if s.is_empty() || s.len() > 5 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok().filter(|p| *p != 0)
}

/// A listener on `addr`, when that is loopback or every interface (an IPv4 loopback address on
/// an IPv6 socket counts as the IPv4 one).
fn reachable(addr: IpAddr, port: u16) -> Option<Listener> {
    let addr = match addr {
        IpAddr::V6(a) => a.to_ipv4_mapped().map_or(IpAddr::V6(a), IpAddr::V4),
        a @ IpAddr::V4(_) => a,
    };
    (addr.is_loopback() || addr.is_unspecified()).then_some(Listener { port, addr })
}

/// One line of a table: a listening socket on loopback or every interface.
fn parse_line(line: &str, v6: bool) -> Option<Listener> {
    let mut cols = line.split_ascii_whitespace();
    // `sl`: the row number, `N:` (the header line has `sl`).
    let sl = cols.next()?;
    if !sl.ends_with(':') || !sl[..sl.len() - 1].bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let local = cols.next()?;
    let _remote = cols.next()?;
    if cols.next()? != LISTEN {
        return None;
    }
    let (addr, port) = local.split_once(':')?;
    let port = hex_u16(port)?;
    if port == 0 {
        return None;
    }
    let addr = if v6 {
        IpAddr::V6(ipv6(addr)?)
    } else {
        IpAddr::V4(ipv4(addr)?)
    };
    let addr = match addr {
        // `::ffff:127.0.0.1`: an IPv4 loopback address on an IPv6 socket.
        IpAddr::V6(a) => a.to_ipv4_mapped().map_or(IpAddr::V6(a), IpAddr::V4),
        a @ IpAddr::V4(_) => a,
    };
    let addr = match addr {
        // Any loopback address (127.0.0.0/8) is reached through 127.0.0.1 only when that is
        // the one listened on: keep the address, so the forward connects to it.
        IpAddr::V4(a) if a.is_loopback() || a.is_unspecified() => IpAddr::V4(a),
        IpAddr::V6(a) if a.is_loopback() || a.is_unspecified() => IpAddr::V6(a),
        _ => return None,
    };
    Some(Listener { port, addr })
}

/// A hex number of exactly 4 digits (a port).
fn hex_u16(s: &str) -> Option<u16> {
    (s.len() == 4 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| u16::from_str_radix(s, 16).ok())
        .flatten()
}

/// One 32-bit word of an address: 8 hex digits, the bytes in network order.
fn word(s: &str) -> Option<[u8; 4]> {
    if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    // Printed as a number in the machine's byte order (little endian).
    Some(u32::from_str_radix(s, 16).ok()?.to_le_bytes())
}

fn ipv4(s: &str) -> Option<Ipv4Addr> {
    word(s).map(Ipv4Addr::from)
}

fn ipv6(s: &str) -> Option<Ipv6Addr> {
    if s.len() != 32 || !s.is_ascii() {
        return None;
    }
    let mut bytes = [0u8; 16];
    for i in 0..4 {
        bytes[i * 4..i * 4 + 4].copy_from_slice(&word(&s[i * 8..i * 8 + 8])?);
    }
    Some(Ipv6Addr::from(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TCP_TABLE: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41237 1 0000000000000000 100 0 0 10 0
   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 19234 1 0000000000000000 100 0 0 10 0
   2: 3500007F:0035 00000000:0000 0A 00000000:00000000 00:00000000 00000000   101        0 17788 1 0000000000000000 100 0 0 10 5
   3: 0500000A:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 20001 1 0000000000000000 100 0 0 10 0
   4: 0100007F:1435 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 41240 1 0000000000000000 20 4 30 10 -1
   5: 0F02000A:0016 0102000A:D2A4 01 00000000:00000000 02:00085E4B 00000000     0        0 41001 4 0000000000000000 20 4 31 10 -1
";

    const TCP6_TABLE: &str = "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000001000000:0FA0 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 52310 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:0016 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 19236 1 0000000000000000 100 0 0 10 0
   2: 0000000000000000FFFF00000100007F:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 52399 1 0000000000000000 100 0 0 10 0
   3: B80D01200000000000000000010000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0000000000000000 100 0 0 10 0
   4: B80D0120000000000000000001000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0000000000000000 100 0 0 10 0
";

    fn l(port: u16, addr: &str) -> Listener {
        Listener {
            port,
            addr: addr.parse().expect("address"),
        }
    }

    #[test]
    fn reads_listening_sockets_from_bsd_netstat() {
        let out = "Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
tcp4       0      0  192.168.1.10.52344     17.57.146.20.5223      ESTABLISHED
tcp4       0      0  127.0.0.1.5173         *.*                    LISTEN
tcp46      0      0  *.3000                 *.*                    LISTEN
tcp6       0      0  ::1.5173               *.*                    LISTEN
tcp6       0      0  *.4000                 *.*                    LISTEN
tcp6       0      0  fe80::1%lo0.631        *.*                    LISTEN
tcp4       0      0  192.168.1.10.8080      *.*                    LISTEN
tcp4       0      0  127.0.0.1.5173         127.0.0.1.50000        ESTABLISHED
tcp4       0      0  127.0.0.1.9000         *.*                    CLOSED
udp4       0      0  *.5353                 *.*
";
        assert_eq!(
            netstat_bsd(out),
            vec![
                l(5173, "127.0.0.1"),
                l(3000, "0.0.0.0"),
                l(5173, "::1"),
                l(4000, "::")
            ]
        );
        assert_eq!(netstat_bsd(""), vec![]);
    }

    #[test]
    fn reads_listening_sockets_from_windows_netstat_in_any_language() {
        let out = "
Aktive Verbindungen

  Proto  Lokale Adresse         Remoteadresse          Status
  TCP    0.0.0.0:135            0.0.0.0:0              ABHÖREN
  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN
  TCP    127.0.0.1:5173         127.0.0.1:50000        HERGESTELLT
  TCP    192.168.1.10:139       0.0.0.0:0              ABHÖREN
  TCP    [::]:445               [::]:0                 ABHÖREN
  TCP    [::1]:4000             [::]:0                 ABHÖREN
  UDP    0.0.0.0:5353           *:*
";
        assert_eq!(
            netstat_windows(out),
            vec![
                l(135, "0.0.0.0"),
                l(5173, "127.0.0.1"),
                l(445, "::"),
                l(4000, "::1")
            ]
        );
    }

    #[test]
    fn lists_listening_sockets_on_loopback_and_everywhere() {
        // 5173 on 127.0.0.1, ssh everywhere, a resolver on 127.0.0.53; not the one on
        // 10.0.0.5, nor connected sockets.
        assert_eq!(
            listeners(TCP_TABLE, false),
            vec![l(5173, "127.0.0.1"), l(22, "0.0.0.0"), l(53, "127.0.0.53")]
        );
    }

    #[test]
    fn lists_ipv6_sockets_and_mapped_ipv4_ones() {
        // ::1, ::, ::ffff:127.0.0.1 (as IPv4); not the global address, nor the malformed one.
        assert_eq!(
            listeners(TCP6_TABLE, true),
            vec![l(4000, "::1"), l(22, "::"), l(8080, "127.0.0.1")]
        );
    }

    #[test]
    fn merges_by_port_preferring_every_interface() {
        let v4 = [l(22, "127.0.0.1"), l(5173, "127.0.0.1")];
        let v6 = [l(22, "::"), l(3000, "::1"), l(5173, "::1")];
        assert_eq!(
            merge(&v4, &v6),
            vec![l(22, "::"), l(3000, "::1"), l(5173, "127.0.0.1")]
        );
    }

    #[test]
    fn connects_to_the_address_listened_on() {
        assert_eq!(l(1, "127.0.0.1").connect_host(), "127.0.0.1");
        assert_eq!(l(1, "127.0.0.53").connect_host(), "127.0.0.53");
        assert_eq!(l(1, "::1").connect_host(), "::1");
        assert_eq!(l(1, "0.0.0.0").connect_host(), "localhost");
        assert_eq!(l(1, "::").connect_host(), "localhost");
        assert!(l(1, "::").any());
        assert!(!l(1, "::1").any());
    }

    #[test]
    fn skips_malformed_and_hostile_lines() {
        for bad in [
            "",
            "garbage",
            "0: 0100007F:1435",
            "0: 0100007F:1435 00000000:0000",
            "x: 0100007F:1435 00000000:0000 0A",
            "0 0100007F:1435 00000000:0000 0A",
            "0: 0100007F:14350 00000000:0000 0A",
            "0: 0100007F:+435 00000000:0000 0A",
            "0: 0100007:1435 00000000:0000 0A",
            "0: 0100007F1435 00000000:0000 0A",
            "0: 0100007F:0000 00000000:0000 0A",
            "0: ０１００００７Ｆ:1435 00000000:0000 0A",
            "0: 0100007F:１４３５ 00000000:0000 0A",
            "0: 0100007F:1435 00000000:0000 0a0",
        ] {
            assert!(listeners(bad, false).is_empty(), "{bad:?}");
        }
        assert!(listeners("0: é0000000000000000000000001000000:0FA0 0 0A", true).is_empty());
        assert!(listeners("0: 0000000000000000000000000100000é:0FA0 0 0A", true).is_empty());
    }

    #[test]
    fn bounds_the_lines_read_and_the_ports_returned() {
        use std::fmt::Write as _;
        let mut big = String::new();
        for i in 1..=2000u32 {
            let _ = writeln!(big, "{i}: 0100007F:{i:04X} 00000000:0000 0A");
        }
        assert_eq!(listeners(&big, false).len(), MAX_PORTS);
        // The same socket listed many times counts once.
        let same = "0: 0100007F:1435 00000000:0000 0A\n".repeat(MAX_LINES * 2);
        assert_eq!(listeners(&same, false), vec![l(5173, "127.0.0.1")]);
        // Only the first lines are looked at.
        let late = format!(
            "{}0: 0100007F:1435 00000000:0000 0A\n",
            "0: 0100007F:1435 0100007F:0001 01\n".repeat(MAX_LINES)
        );
        assert!(listeners(&late, false).is_empty());
    }
}
