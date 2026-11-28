// SPDX-License-Identifier: GPL-3.0-or-later
//! Local-network side of pairing: which addresses the offering device advertises, the
//! short-lived listener, and connecting to the advertised candidates.

use crate::error::SyncError;
use std::future::poll_fn;
use std::net::{IpAddr, SocketAddr};
use std::task::Poll;
use tokio::net::{TcpListener, TcpStream};

/// At most this many addresses are advertised (keeps the QR code small).
pub const MAX_ADDRS: usize = 6;
/// At most this many IPv6 addresses are advertised (hosts often have several temporary ones).
const MAX_V6: usize = 2;

/// Interface names of container, VM and peer-to-peer adapters, which are never the network
/// two devices share (Docker, WSL/Hyper-V, VirtualBox, VMware, libvirt, Apple AWDL ...).
const VIRTUAL: &[&str] = &[
    "docker",
    "veth",
    "br-",
    "virbr",
    "vmnet",
    "vboxnet",
    "virtualbox",
    "vmware",
    "vethernet",
    "hyper-v",
    "wsl",
    "lxc",
    "lxd",
    "podman",
    "cni",
    "flannel",
    "awdl",
    "llw",
    "anpi",
    "bridge",
];
/// VPN-like adapters: still offered (pairing over a VPN can work) but tried last.
const TUNNEL: &[&str] = &["tun", "tap", "wg", "tailscale", "zt", "ppp", "ipsec", "vpn"];

fn usable(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            !(v4.is_loopback()
                || v4.is_unspecified()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_documentation())
        }
        IpAddr::V6(v6) => {
            let seg0 = v6.segments()[0];
            let link_local = seg0 & 0xffc0 == 0xfe80;
            let unique_local = seg0 & 0xfe00 == 0xfc00;
            let global = seg0 & 0xe000 == 0x2000;
            !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || link_local)
                && (unique_local || global)
                && v6.to_ipv4_mapped().is_none()
        }
    }
}

fn rank(name: &str, ip: IpAddr) -> u8 {
    let base = match ip {
        IpAddr::V4(v4) if v4.is_private() => 0,
        IpAddr::V6(v6) if v6.segments()[0] & 0xfe00 == 0xfc00 => 1,
        IpAddr::V4(_) => 2,
        IpAddr::V6(_) => 3,
    };
    let name = name.to_ascii_lowercase();
    if TUNNEL.iter().any(|t| name.contains(t)) {
        base + 4
    } else {
        base
    }
}

/// Chooses the addresses to advertise from `(interface name, address)` pairs: no loopback,
/// link-local, multicast or virtual adapters; private IPv4 first, then IPv6 unique-local,
/// other IPv4, global IPv6, and VPN adapters last; at most [`MAX_ADDRS`].
pub fn select_addresses(interfaces: impl IntoIterator<Item = (String, IpAddr)>) -> Vec<IpAddr> {
    let mut cands: Vec<(u8, usize, IpAddr)> = Vec::new();
    for (i, (name, ip)) in interfaces.into_iter().enumerate() {
        let lower = name.to_ascii_lowercase();
        if !usable(ip) || VIRTUAL.iter().any(|v| lower.contains(v)) {
            continue;
        }
        if cands.iter().any(|(_, _, c)| *c == ip) {
            continue;
        }
        cands.push((rank(&name, ip), i, ip));
    }
    cands.sort_by_key(|(r, i, _)| (*r, *i));
    let mut out = Vec::new();
    let mut v6 = 0;
    for (_, _, ip) in cands {
        if ip.is_ipv6() {
            if v6 == MAX_V6 {
                continue;
            }
            v6 += 1;
        }
        out.push(ip);
        if out.len() == MAX_ADDRS {
            break;
        }
    }
    out
}

/// The addresses of this device's network interfaces that pairing advertises.
pub fn lan_addresses() -> Vec<IpAddr> {
    match if_addrs::get_if_addrs() {
        Ok(ifaces) => select_addresses(
            ifaces
                .into_iter()
                .filter(if_addrs::Interface::is_oper_up)
                .map(|i| {
                    let ip = i.ip();
                    (i.name, ip)
                }),
        ),
        Err(e) => {
            tracing::warn!("cannot list network interfaces: {e}");
            Vec::new()
        }
    }
}

/// The offering device's listener: one socket per advertised address, all on the same
/// random port. Dropping it closes every socket.
#[derive(Debug)]
pub struct PairingListener {
    listeners: Vec<TcpListener>,
    addrs: Vec<IpAddr>,
    port: u16,
}

impl PairingListener {
    /// Binds one random port on each of `addrs`; addresses that cannot be bound are skipped
    /// (and not advertised).
    pub async fn bind(addrs: &[IpAddr]) -> Result<Self, SyncError> {
        if addrs.is_empty() {
            return Err(SyncError::Unreachable(
                "this device is not connected to a network".into(),
            ));
        }
        let mut last_err: Option<std::io::Error> = None;
        // The first address that binds picks the port; if another address already has it in
        // use, start over with a new one.
        for _ in 0..5 {
            let (mut listeners, mut bound, mut port) = (Vec::new(), Vec::new(), 0u16);
            let mut collision = false;
            for &ip in addrs {
                match TcpListener::bind(SocketAddr::new(ip, port)).await {
                    Ok(l) => {
                        if port == 0 {
                            port = l.local_addr()?.port();
                        }
                        listeners.push(l);
                        bound.push(ip);
                    }
                    Err(e) if port != 0 && e.kind() == std::io::ErrorKind::AddrInUse => {
                        collision = true;
                        break;
                    }
                    Err(e) => last_err = Some(e),
                }
            }
            if collision {
                continue;
            }
            if !listeners.is_empty() {
                return Ok(Self {
                    listeners,
                    addrs: bound,
                    port,
                });
            }
            break;
        }
        Err(SyncError::Unreachable(format!(
            "cannot listen for the other device: {}",
            last_err.map_or_else(|| "no usable address".to_owned(), |e| e.to_string())
        )))
    }

    /// The addresses actually listened on, in advertising order.
    pub fn addrs(&self) -> &[IpAddr] {
        &self.addrs
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Waits for the next connection on any of the sockets.
    pub async fn accept(&self) -> std::io::Result<(TcpStream, SocketAddr)> {
        poll_fn(|cx| {
            for l in &self.listeners {
                if let Poll::Ready(r) = l.poll_accept(cx) {
                    return Poll::Ready(r);
                }
            }
            Poll::Pending
        })
        .await
    }
}

/// `ip:port` list for messages.
pub(crate) fn describe(addrs: &[IpAddr], port: u16) -> String {
    addrs
        .iter()
        .map(|ip| SocketAddr::new(*ip, port).to_string())
        .collect::<Vec<_>>()
        .join(", ")
}

/// Whether a payload address may be connected to.
pub(crate) fn acceptable_candidate(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !(v4.is_unspecified() || v4.is_multicast() || v4.is_broadcast()),
        IpAddr::V6(v6) => !(v6.is_unspecified() || v6.is_multicast()),
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn selection_prefers_lan_and_drops_virtual_and_link_local() {
        let got = select_addresses([
            ("lo".to_owned(), ip("127.0.0.1")),
            ("docker0".to_owned(), ip("172.17.0.1")),
            ("vEthernet (WSL)".to_owned(), ip("172.29.0.1")),
            ("utun3".to_owned(), ip("100.101.1.2")),
            ("en0".to_owned(), ip("fe80::1")),
            ("en0".to_owned(), ip("2001:db8::5")),
            ("en0".to_owned(), ip("2001:db8::6")),
            ("en0".to_owned(), ip("2001:db8::7")),
            ("en0".to_owned(), ip("169.254.3.4")),
            ("WLAN".to_owned(), ip("192.168.1.20")),
            ("en0".to_owned(), ip("fd12::20")),
            ("Ethernet".to_owned(), ip("192.168.1.20")),
            ("eth1".to_owned(), ip("203.0.113.9")),
        ]);
        assert_eq!(
            got,
            vec![
                ip("192.168.1.20"),
                ip("fd12::20"),
                ip("2001:db8::5"),
                ip("100.101.1.2"),
            ]
        );
        assert!(select_addresses(Vec::new()).is_empty());
    }

    #[test]
    fn selection_is_capped() {
        let many = (1..=20).map(|n| (format!("eth{n}"), ip(&format!("10.0.0.{n}"))));
        assert_eq!(select_addresses(many).len(), MAX_ADDRS);
    }

    #[tokio::test]
    async fn listener_binds_one_port_on_every_address() {
        let l = PairingListener::bind(&[ip("127.0.0.1"), ip("::1")])
            .await
            .unwrap();
        assert_ne!(l.port(), 0);
        assert!(l.addrs().contains(&ip("127.0.0.1")));
        let port = l.port();
        let accept = tokio::spawn(async move {
            let (_s, peer) = l.accept().await.unwrap();
            peer
        });
        TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        assert!(accept.await.unwrap().ip().is_loopback());
        assert!(PairingListener::bind(&[]).await.is_err());
    }
}
